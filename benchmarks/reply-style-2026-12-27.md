# Reply style and plain output (2026-12-27)

## What changed

- `lib/reply-guard.mjs`: plain chat answers stay whole (default limit 40 lines / 4000 chars), with no dedupe and no line cut. Markdown headings, bold/italic, inline code and code fences are stripped while keeping the words. A fenced code block stays only when the user asked for code. A bare `Done.` claim without a real passed check is replaced with the missing checks.
- `lib/clean-screen.mjs`: progress lines are plain (`writing server.mjs`, `reading ...`, `test passed`, `ran a command`), a failed check says `test failed, fixing it (...)`, and retry overflow says `more steps are failing; still working. /details shows them.` Stop reasons pass through `plainReason()` to remove banned developer wording.
- `lib/not-done.mjs`, `lib/session-guard.mjs`, `lib/phase-checkpoint.mjs`, `lib/failure-packet.mjs`, `lib/task-summary.mjs`, `lib/task-report.mjs`, `lib/errors.mjs`, `lib/stall.mjs`, `lib/task-checkpoint.mjs`: stop, recovery, failure and timeout lines rewritten in plain words with the next action (for example `I saved the work, type /resume to pick it up`). The error hint for timeouts/network points to `/model` and `/resume`, and the SIGKILL branch checks the raw signal value so Android OOM kills still get the plain `Killed: ...` line.
- `bin/termux-code.mjs`: stop notes use `I stopped because ...` instead of `Turn incomplete: ...`; recovery/budget/checkpoint lines are plain; the `[budget]` log says `I stopped before asking for more work`; `[provider-error]` retry lines are hidden in clean-screen mode unless `--verbose`; `printAnswer`/`finalAnswer` pass the user prompt for code detection and use the plain-chat 40-line/4000-char limit; big-task and swarm lane progress lines are plain (`writing ...`, `test passed`, `resumed N file(s) already written`).
- `lib/big-task-lane.mjs`, `lib/swarm-lane.mjs`: progress lines match the plain wording.

## Banned-word scan

Scanned `bin/` and `lib/` for developer wording in output lines: `escalation ladder`, `honest partial`, `checkpoint kept`, `phase blocked`, `gate on disk`, `stub/placeholder`, `SIGTERM` and `Turn incomplete`. The only matches left are comments and the replacement patterns inside `lib/clean-screen.mjs` that sanitize old wording. Stop and clean-screen messages use the plain lines listed above.

## Tests

New regression file `tests/reply-style-2026-12-27.test.mjs` is registered in `package.json`. It covers:

- every rewritten stop/error line (plain wording, `/resume` next action, no banned words);
- a five-name answer and a three-line haiku kept whole in plain chat;
- markdown headings, bold and fences stripped while keeping the words;
- code kept only when the user asked for code;
- `Done.` without a verified check becoming `Still missing: ...`;
- plain progress lines for write/read/test pass/test fail and retry overflow.

Old tests that asserted the removed wording were updated to the plain lines.

Full suite: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`

```
ℹ tests 4812
ℹ pass 4812
ℹ fail 0
EXIT=0
```

## Live keyless check

All runs used `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`, `--free-only`, no keys and no signup. `venice-guest` was not used. Temporary workspaces were removed after the runs.

### 1. Simple prompt

Command: `node bin/termux-code.mjs -p "Say hello in one short line." --free-only --timeout 60 --provider-wait 90`

stdout:

```
Hello! 👋
```

stderr (plain startup and session lines):

```
[session] Last time, the run stopped because the phone or a timeout stopped it at 2026-12-27 22:39 UTC. I saved your work; type /resume to pick it up again.
Working on it... (0s) · checking the task and context · ctrl-c to stop
```

Exit 0.

### 2. Small task: create `greet.mjs` and `greet.test.mjs`, run the test

Command: `node bin/termux-code.mjs -p "Create greet.mjs exporting greet(name) returning 'Hi ' + name; create greet.test.mjs testing it with node:test; run node --test greet.test.mjs until it passes. Keep it small." --free-only --timeout 120 --provider-wait 120`

First run (before the `[provider-error]` gating):

stdout:

```
Done. A project check passed after the last edit. Changed: greet.mjs, greet.test.mjs.
```

stderr progress lines:

```
  writing greet.mjs
  writing greet.test.mjs
  test passed

  Done: everything asked for, tests passed.
  Not done yet: nothing.
  Next: nothing. /details shows the full report.
  Changed: greet.mjs, greet.test.mjs · Checked: node --test greet.test.mjs passed
```

Exit 0. The `[provider-error]` retry lines were still visible before this run and were then hidden in clean-screen mode.

Second run in a fresh temp folder, after the gating:

stdout:

```
Changed: greet.mjs, greet.test.mjs.
Still missing: Write greet.mjs exporting greet(name) -> 'Hi ' + name; Write greet.test.mjs testing it with node:test; Run node --test greet.test.mjs until it passes
```

stderr stop line:

```
I stopped. I tried several ways without progress. I saved the work; type /resume to pick it up. /details shows what is left.
```

The two files landed and `node --test greet.test.mjs` passed, but the turn ended partial and printed `Still missing: ...` with no `Done.` claim. The retry wall (`[provider-error]`) was gone. This is reported as seen: the files and check landed, but the task still ended in a partial state on that run.
