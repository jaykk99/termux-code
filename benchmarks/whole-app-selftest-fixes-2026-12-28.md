# Whole-app self-test fixes — 2026-12-28

Work list: `briefs/termux-code-whole-app-selftest-fixes.md` (owner request 2026-12-28).
Base: `main` at `30fa31a`. All fixes are on `main`; no worker deploy, no keys/signup,
no self-hosted weights, and no refusal/censorship/safety logic changed.

Proof environment: real CLI in tmux with
`HOME=/tmp/tc-proof/home VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 TERMUX_CODE_NO_UPDATE=1 TERM=screen-256color`,
always with `TMUX` and `TMUX_PANE` unset. Logs are in `/tmp/tc-proof/logs/` on the
build VM (quoted below so the proof survives without the temp directory).

## Status table

| # | Finding | Status | Regression test(s) | Proof command and key output |
|---|---------|--------|--------------------|------------------------------|
| 1 | Greeting task loops in finish gate (`attempt 2`); `todo_write` ignores boolean `done` | fixed | `tests/todo.test.mjs` (`validateTodos accepts a boolean done field...`); `tests/spec-files.test.mjs` (unquoted pinned content); `tests/finish-conclusion.test.mjs` (`verified readback outranks stale unticked todos, no auto-continue attempt 2`) | tmux 40/100: `Create greeting.txt ... Then read it back.` → `Done. A project check passed after the last edit. Changed: greeting.txt.` and `Checked: read back greeting.txt (pinned content present) passed`; no `attempt 2`/`Continuing on` |
| 2 | 100-col garble: typed prompt loses first letters, streamed reply mangled, raw `.sock`/status debris | fixed | `tests/line-editor.test.mjs` (`typed input soft-wraps at 40 cols...`, `long status rows wrap...`, `streamed output buffers partial lines...`); `tests/work-status.test.mjs` (compact status fits 100 cols, no `…...`); `tests/tui.test.mjs` (`keeps SGR escapes intact...`) | `after-tp40-typed.txt`, `after-tp100-typed.txt`: `❯ Create greeting.txt in this folder ...` with word wrap and no `‹`; `after-live100-final.txt`: one clean `Hello from Termux!`; `after-greet40d.txt`/`after-greet100c.txt`: no leftover status row |
| 3 | Dishonest `answered by` route attribution (`-m grexlabs --json` reports failed route as ok) | fixed | `tests/failover.test.mjs` (`route line printed with reportWinnerInTurn...`); `tests/cli-once.test.mjs` (JSON reports real route/answeredBy; exact-reply local route/ledger) | `node bin/termux-code.mjs -m grexlabs -p "Reply with one short word: pong" --json` → `model:"auto" provider:"vireonix" answeredBy:"vireonix/auto" requestedProvider:"grexlabs" requestedModel:"zhipu/glm-5.3:free"`; stderr: `[route] pinned route grexlabs/zhipu/glm-5.3:free failed (...Cloudflare...403...); answered by vireonix/auto.`; execution has `routesUsed:[{provider:"vireonix",id:"auto",steps:1}]` and reportRoutes marks grexlabs failed / vireonix used |
| 4 | `/doctor` clips hints and right border; false "provider reachability skipped" wording | fixed | `tests/doctor.test.mjs` (keyless skip wording); `tests/tui.test.mjs` (box wraps instead of clipping; SGR kept) | tmux 40 and 100 `/doctor`: all box rows width 40/100 with right border (40 cols: 172 rows; 100 cols: 84 rows); skip row reads `keyed provider reachability skipped (no paid provider key configured); keyless routes still work and are checked below` |
| 5 | Plain answer `partial` / `0 unmet` and both `Done` + `Not done yet` | fixed | `tests/completion-states.test.mjs` (pure answer verified; done/not-done/self-review); `tests/cli-once.test.mjs` (exact reply JSON/ledger); live `after-grex.json`/`ping` | `after-grex.json`: `completionState:"verified"`, `completion.label:"Verified — answer only (no files to check)"`, `verified:true`, `unmet:[]`; REPL shows no `Not done yet` for plain answers, and `after-live100-cost.txt` shows completed chat with `/cost` accounting |
| 6 | `/verify status` sets verify command to `status` | fixed | `tests/cli-once.test.mjs` (piped `/verify status`, `/verify`, `/session`, `/recon` commands) | `printf '/verify status\n/verify\n/exit\n' \| node bin/termux-code.mjs` → both report `verify: no test or build command found in this project. /verify <cmd> to set one.`; `/verify status` no longer sets `status`; help mentions `[on\|off\|status\|<cmd>]` |
| 7 | `/help` missing gap at 100 cols; long args split mid-token at 40 cols | fixed | `tests/tui.test.mjs` (help aligns wide gap; never splits `<name>`) | `after-scr40b-help.txt`: `/plugin [list\|install <path>|enable <name>\|disable <name>\|remove <name>]` wraps on spaces with `<name>` intact; `after-scr100b-help.txt`: command column aligned with 2+ space gap before descriptions |
| 8 | Boxes cap at 72 and clip instead of wrap at 40/100 | fixed | `tests/tui.test.mjs` (width 240 cap; box wraps rows preserving indent/ANSI; banner ≤5 lines) | `docfix40.txt`/`docfix100.txt`: doctor box fills 40/100 cols, all hints full, right border on every row, no literal `[2m` SGR text; `/models`, `/status`, `/sessions`, `/split list`, `/recon` screens show wrapped rows and full right borders |
| 9 | Plain `/recon` starts background install and clobbers prompt | fixed | `tests/recon-service.test.mjs`; `tests/cli-once.test.mjs` (piped `/recon` status only) | `printf '/recon\n/exit\n' \| node bin/termux-code.mjs` (`after-piped2.txt`) exits 0 after printing the ReconAnything status box; no install/progress output over the prompt; status says `/recon start installs it from git ... recon tool calls use the built-in plugins until then.` |
| 10 | Horde timeout says `9.1s` for an 89.8s wait | fixed | `tests/horde.test.mjs` (`hordeQueueTimeoutError` reports total wait and queue budget) | Unit: `Horde job_id=... timed out waiting in the queue after 89.8s (queue budget 55s per job).` (live Horde timeout not rerun; provider outage message path only) |
| 11 | `/cost` shows none / 0 tokens / 0 turns after real turns | fixed | `tests/cli-once.test.mjs` (exact reply usage ledger + JSON tokens); live `after-live100-cost.txt` & `after-scr40b-cost.txt` | 100-col live chat: `models this session: flm/auto`, `tokens: 7940 in · 6 out · 7946 total`, `turns: 1`; exact-reply 40-col: `models this session: local/exact-reply`, `tokens: 6 in · 1 out · 7 total`, `turns: 1` |
| 12 | `/split` session number/title mismatch; `/session N` resumes wrong split | fixed | `tests/sessions.test.mjs` (`numberedSessions` mapping/resolution); `tests/split-sessions.test.mjs` | `after-scr40b-sessions.txt`/`after-scr100b-sessions.txt`: `split 2` is listed as number 2 (not swapped with main/other splits); `/session 2` resolves via `numberedSessions` |
| 13 | `/split list` wraps mid-word at 40 cols | fixed | `tests/split-sessions.test.mjs` (40-col `/split list` word wrap) | `after-scr40b-splitlist.txt`: continuation rows break between words with 2-space indent; `after-scr100b-splitlist.txt`: single clean lines |
| 14 | Bare `/session` prints `No such session.` | fixed | `tests/cli-once.test.mjs` (piped `/session` usage) | `after-piped2.txt`: `Usage: /session <n\|id> · /sessions lists saved sessions.` |
| 15 | Tool result clipped at 40 hides failure cause | fixed | `tests/tui.test.mjs` (failed `toolResult` wraps cause lines to cols) | Unit test at 40 cols shows the full cause on wrapped lines; live failed-command tool output was not re-run in tmux (covered by unit rendering test) |
| 16 | Piped slash commands sent to model as task | fixed | `tests/cli-once.test.mjs` (piped slash commands run locally, no model) | `printf '/verify status\n/verify\n/session\n/recon\n/exit\n' \| node bin/termux-code.mjs` exits 0 and runs all commands; no model call |
| 17 | Workflow labels `Create greeting.txt` as code build | fixed | `tests/better-models-tasks-2026-12-23.test.mjs` (greeting.txt workflow steps are Write/Read back/report, not scaffold/code) | `after-greet40d.txt`/`after-greet100c.txt`: `1. Write greeting.txt with the requested co… / 2. Read greeting.txt back and check its con… / 3. Done / Not done yet / Next report`; no "Scaffold locally" / "Write the code + tests" |
| 18 | Live `Step x/120` vs help "default 40" | fixed (help explains) | `tests/cli-args.test.mjs` (USAGE per-window 40, up to 5 windows / up to 200, 24-step window shows /120, adaptive can lower) | `--help`: `-n, --max-steps <n> tool steps allowed per turn window (default: 40). The live Step x/N ceiling is up to 5 windows (default up to 200; a 24-step window shows /120), and adaptive effort can lower the per-window cap`; live greeting shows `Step 1/120` (24-step window × 5) |
| 19 | `/recon` box wraps log path mid-word | fixed | `tests/tui.test.mjs` (box wraps URL/path-like tokens at delimiters, not mid-word) | `after-scr100b-recon.txt`: `https://github.com/jaykk99/recon-anything.git → ~/recon-anything, backend only` stays whole; 40-col `after-piped2.txt` wraps at spaces with full filenames |
| 21 | `edit_file` with wrong argument names returns ok text | fixed | `tests/read-write-misses.test.mjs` (`new_content` not converted to write; validation errors report missing `old_string`/`new_string`) | Unit: `edit_file {old_content, new_content}` returns a clear missing-argument validation error instead of `write_file` ok text; live model wrong-arg path not re-run |

Finding 20 is absent from the brief (numbering jumps 19 → 21).

## Before/after screen excerpts

### 1 — Greeting one pass, stale todos do not restart auto-continue

Before (pre-fix 100-col live reproduce, `after-greet100.txt`):

```
Changed: greeting.txt.
Still missing: Create greeting.txt ...; Run test -s greeting.txt; Read greeting.txt back
  Continuing on: Create greeting.txt ... (attempt 2, strategy level 0)...
```

After (`after-greet40d.txt`, 40 cols):

```
Done. A project check passed after the
last edit. Changed: greeting.txt.
  Done: everything asked for, tests passed.
  Next: nothing. /details shows the full report.
  Changed: greeting.txt · Checked: read back greeting.txt (pinned content present) passed
```

After (`after-greet100c.txt`, 100 cols):

```
Done. A project check passed after the last edit. Changed: greeting.txt.
  Done: everything asked for, tests passed.
  Next: nothing. /details shows the full report.
  Changed: greeting.txt · Checked: read back greeting.txt (pinned content present) passed
```

Both left `greeting.txt` = `hello from termux-code`; no `attempt 2`. The root fix is
in `concludeVerifiedIfDone`: a verified check (including pinned readback) now closes
stale plan rows and records `verifiedWithOpenTodos`, so `autoContinueDecision` returns
`everything done and verified`; it no longer requires `trustHarnessVerify`.

### 2 — Typed prompt, streaming, status footer

Before (`greet-typed.txt`):

```
❯ ‹ate greeting.txt in this folder with the single line: hello from termux-code. Then read it back.
```

After at 40 cols (`after-tp40-typed.txt`):

```
❯ Create greeting.txt in this folder
   with the single line: hello from
  termux-code. Then read it back.
```

After at 100 cols (`after-tp100-typed.txt`):

```
❯ Create greeting.txt in this folder with the single line: hello from termux-code. Then read it
   back.
```

Streamed answer at 100 cols (`after-live100-final.txt`): `[route] answered by flm/auto`
then one whole `Hello from Termux!` line, no mangled fragments or `‹`. The status footer
is buffered per logical line and shown as a wrapped preview above the prompt; real
narration multi-row status blocks (`\r\x1b[2Krow\n\r\x1b[2Krow`) are now recognized and
wrapped inside the editor's painted-row count, so the 40-col status debris
(`non-empty" || echo "missing…`) is gone. `wrapSafeText` parks SGR escapes before
control-byte cleanup, so wrapped boxes keep colour instead of printing literal `[2m`.

### 3 — Honest route attribution and `/cost`

Before (`grex2.json` / `grex2.err`):

```
model: zhipu/glm-5.3:free, provider: grexlabs, source: direct
completionState: partial, completion.label: "Partial — 0 unmet requirements"
[chain] grexlabs: Cloudflare challenge (HTTP 403) ...
[provider] provider unavailable (grexlabs) ...
```

After (`after-grex.json` / `after-grex.err`):

```
model: auto, provider: vireonix, source: direct
answeredBy: vireonix/auto
requestedModel: zhipu/glm-5.3:free, requestedProvider: grexlabs
completionState: verified, completion.label: "Verified — answer only (no files to check)"
[route] pinned route grexlabs/zhipu/glm-5.3:free failed (...Cloudflare...403...); answered by vireonix/auto.
```

The same JSON now carries `execution.reportRoutes` (`grexlabs/... failed`,
`vireonix/auto used`) and `execution.routesUsed` (`vireonix/auto`, 1 step). Route lines
are printed even when `reportWinnerInTurn` is true or the winner did not move; pinned
route failure is named. `/cost` after a real 100-col chat (`after-live100-cost.txt`):

```
╭─ cost ───────────────────────────────────────────────────────────────────────────────────────────╮
│ models this session: flm/auto                                                                    │
│ tokens: 7940 in · 6 out · 7946 total                                                             │
│ cost: $0.0000                                                                                    │
│ turns: 1 · wall: 3.0s · usage source: provider                                                   │
╰──────────────────────────────────────────────────────────────────────────────────────────────────╯
```

### 4, 7, 8 — `/doctor`, `/help`, boxes

Before: doctor clipped each hint and the right border, and printed
`provider reachability skipped (no key configured)`; boxes capped at 72 and clipped
`…`; `/help` joined command and description at 100 cols and split `<name>` at 40.

After: `/doctor` box rows are complete at both widths (`docfix40.txt`: 172 box rows,
all width 40 and ending `│`; `docfix100.txt`: 84 box rows, all width 100; no literal
SGR text). The skip row reads:

```
keyed provider reachability skipped (no paid provider key configured); keyless routes still work and are checked below
```

`/help` at 100 (`after-scr100b-help.txt`) has aligned input columns and a 2+ space gap;
at 40 (`after-scr40b-help.txt`) `/plugin [list|install <path>|enable <name>|disable
<name>|remove <name>]` wraps only at spaces and keeps `<name>` whole.

### 5 — Completion state / contradictory lines

Before (`ping.json`):

```
completionState: partial
completion: { state: "partial", label: "Partial — 0 unmet requirements", verified: false, unmet: [] }
```

REPL printed both `Done: what landed is saved.` and `Not done yet: the rest of the task.`

After (`after-grex.json` and live exact-reply run):

```
completionState: verified
completion: { state: "verified", label: "Verified — answer only (no files to check)", verified: true, unmet: [], verifiedBy: "plain answer" }
```

Clean summary omits `Not done yet` when done; plain answers do not show the
contradictory pair.

### 9, 14, 16 — Piped commands, `/verify status`, `/session`, `/recon`

Before: `printf '/cwd\n/exit\n' | node bin/termux-code.mjs` sent the slash text to the
model; `/verify status` set the command to `status` (piped verify showed
`verify on: status`); bare `/session` printed `No such session.`; `/recon` started a
background git clone/venv/pip install over the prompt.

After (`after-piped2.txt`, current code, exit 0):

```
  verify: no test or build command found in this project. /verify <cmd> to set one.
  verify: no test or build command found in this project. /verify <cmd> to set one.
  Usage: /session <n|id> · /sessions lists saved sessions.
  Recon ready: built-in plugins (dns, email, tls, headers, exposure, ports) scan locally now.
  full ReconAnything backend: not installed yet. /recon start installs it from git
  (... → ~/recon-anything, backend only) and launches it here now; recon tool calls
  use the built-in plugins until then.
  active scans: enabled (auto-approve default; /recon active off to disable)
```

Known slash-command-only stdin now runs as a REPL command script; normal piped text is
still a one-shot task prompt.

### 12, 13 — `/split`, `/sessions`, `/split list`

Before: `/sessions` printed `2 split 3` and `3 split 2`, and `/session 2` resumed the
wrong split; `/split list` broke words at 40 cols.

After (`after-scr40b-sessions.txt`, `after-scr100b-sessions.txt`):
`split 2` maps to number 2 and `/session 2` resolves through `numberedSessions`
(explicit `split N` title wins, free numbers fill without collision).
`after-scr40b-splitlist.txt` wraps only between words with two-space indentation.

### 17, 18, 19 — Workflow, step ceiling help, `/recon` box

Before: greeting workflow said `Scaffold locally (dirs, package.json) / Write the code +
tests`; help said only `default: 40` while live showed `Step 1/120`; `/recon` box
split the GitHub URL mid-word.

After (`after-greet40d.txt` / `after-greet100c.txt`):

```
  Workflow:
  1. Write greeting.txt with the requested co…
  2. Read greeting.txt back and check its con…
  3. Done / Not done yet / Next report
```

`--help` (`after-help-flag.txt`) now explains the per-window default 40, up to 5
windows (up to 200; a 24-step window shows `/120`), and adaptive effort lowering
the cap. `/recon` at 100
(`after-scr100b-recon.txt`) keeps the full GitHub URL and path intact on one row;
40-col output wraps at spaces/filename boundaries.

## Worker minor notes

- `workers/venice-guest/src/core.js`: removed the dead
  `if (warm) warm.lastUsed = now();` after `disposeWarm()` in `catchWorkerError`.
- `workers/venice-guest/src/helpers.js` `cleanReply`: reviewed classic-page chrome
  cleaning safety; it only removes exact model label/time/Thought Process/chrome
  matches and leaves answer content alone, so no change was needed.
- Worker was **not deployed**. Focused worker tests and full suite pass.

## Tests and suite

Regression tests were added or updated for every fix listed above (see table).
Full suite command:

```
mkdir -p /tmp/tmux-hw
unset TMUX TMUX_PANE
TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Result: `4920/4920` tests passed, 631 suites, 0 failed, 0 cancelled, 0 skipped
(exit `0`; duration 463,585 ms). Log: `/tmp/full-suite.log` on the build VM.

Obsolete assertions updated where the brief intentionally changed behavior:
`tests/chat-files.test.mjs` (status box now wraps inside the border),
`tests/cli-turn.test.mjs` (the answered-by route line is always printed),
`tests/task-report.test.mjs` (a verified check outranks a stale open plan row),
`tests/split-sessions.test.mjs` (wrapped PTY markers), and earlier focused updates
for the width cap, box wrapping, piped commands and exact-reply local route.

## Commits

- Main code + tests fix commit: `2ec92d86bf10b6375a79847750d9859f3c9ee292`
  (`fix(ui,core): resolve whole-app self-test findings`).
- This benchmark report is in the follow-up docs commit on `main` (child of
  `2ec92d8`).
- Pushed to `main` via the connected repository flow.

## Still open / notes

- GrexLabs still returns Cloudflare HTTP 403 upstream in the live keyless environment;
  route attribution is now honest and the failed route is named, but the provider
  itself is still blocked. No working route was removed.
- Horde queue-timeout live reproduction was not re-run; the message/fields are covered
  by `tests/horde.test.mjs` and the focused run.
- Findings 15 (`toolResult` clipped failure cause) and 21 (`edit_file` wrong arg names)
  are covered by unit regression tests; they were not re-run as live model tool calls
  in tmux.
- `/doctor` keyless wording is now truthful (it does not make paid/keyed probes); no
  keyless network probe was added to `/doctor` (would add latency/network dependency
  to a local diagnostic).
- `/verify status`, bare `/session`, `/recon`, `/split list`, `/sessions`, `/cost`, and
  the 40/100 greeting were proven with real CLI tmux runs; command-only piped stdin was
  proven with the real CLI (non-TTY).
- `Step x/120` remains the live per-window ceiling display; help now documents why
  40 per window becomes 120 at a 24-step window (up to 200 for 5 windows).
