# Round 18: phone-UX audit fixes

Date: 2026-12-29/30. Start commit: `86dbde69736c79ea7100cec11f6ad71d54607054`
(remote `main` was still this commit when the round started; no owner commits were
present to rebase over). Scope: `termux-code` app code, tests and this report only.
`workers/` is untouched. No refusal/censorship logic, approval prompts or
"type continue" instructions were added.

All proof is local and keyless: fake routes, fake TTY/input, temp directories and
local unit/CLI runs. No live provider route was called, and the shared
AbliteratedAI allowance was not spent.

## Regression tests

New file: `tests/phone-ux-round18-2026-12-29.test.mjs` (registered at
`package.json:504`). The same file was copied into a clean detached worktree at
`86dbde6` and run with `node --test`: **9 failed / 0 passed**. On the working tree:
**9 passed / 0 failed** (`node --test tests/phone-ux-round18-2026-12-29.test.mjs`).

| # | Test name | On `86dbde6` | After |
|---|---|---|---|
| 1 | `round18 item1: interactive long paste is staged on disk with pinned path and outline` | fail (`stageChatPrompt` undefined) | pass |
| 2 | `round18 item2: unverified stop is honest, no Done claim and no type continue` | fail (`cleanScreenNextText` undefined; old bin still has `Done: what landed`) | pass |
| 3 | `round18 item3: /split keeps prompt verbatim and uses the full brief with its real size` | fail (parser strips quotes/newlines, `together` false handling, 1000-char cut) | pass |
| 4 | `round18 item4: fenced code wraps at 40 columns and the model picker box stays aligned` | fail (no wrapped continuation rows; picker rows over 40) | pass |
| 5 | `round18 item5: compact wait line shows elapsed and switch state and fits 40 columns` | fail (no `12s`, old lines have no elapsed/switch wording) | pass |
| 6 | `round18 item6: /rewind picker is a short numbered list and wrong numbers do not fall back` | fail (`formatRewindPicker`/`resolveRewindPick` undefined; old list-index fallback) | pass |
| 7 | `round18 item7: /loop accepts word and compact durations and keeps the goal verbatim` | fail (`parseDuration('30 minutes')` was null; no `parseLoopCommand`) | pass |
| 8 | `round18 item8: no-answer line dedupes step, shortens routes and wraps to 40 columns` | fail (`shortRouteLabel` undefined; old line prints `step step` and raw ids) | pass |
| 9 | `round18 item9: typing after a 100k paste reuses chunks and stays fast` | fail (no per-line chunk cache; whole buffer repainted per key) | pass |

## Item-by-item changes

### 1. Interactive long paste was never staged

- `lib/prompt-input.mjs:581` adds `stageChatPrompt(input, root)`, wrapping
  `stageBigPrompt` and returning a one-line notice `prompt saved at <path>`.
- `bin/termux-code.mjs:20260-20268` resets `activeBigPrompt`, stages the
  interactive prompt before the turn (fails closed with no model call if the
  staged write fails), and prints one short `[input] prompt saved at ...` line.
  `bin/termux-code.mjs:20390` passes `promptContext: activeBigPrompt`; the
  active staged context carries the pinned path, outline and work order to the
  model, and is cleared in the turn `finally` at `bin/termux-code.mjs:20424`.
- Before: only the one-shot path called `stageBigPrompt`, so the interactive
  clip marker named a file that did not exist. After: the exact paste bytes are
  on disk plus the outline, and both the reference and work order carry the
  pinned path and outline (`tests/phone-ux-round18-2026-12-29.test.mjs:26`).

### 2. Unverified stop wording

- `lib/not-done.mjs:829` adds `cleanScreenNextText(metrics)`; `:847`
  `cleanScreenNextLine` now uses it and says `/resume`, never "type continue".
- `bin/termux-code.mjs:12846-12854`: verified endings keep
  `Done: everything asked for, tests passed.` + `Next: nothing.`; unverified
  endings print only one plain line:
  `Not done yet: <missing> · next: <what next>. /details shows the full report.`
  No `Done: what landed is saved.`, no standalone `Next:`, and the `Changed:`
  line is kept only for verified endings.
- Before: unverified stops said `Done: what landed is saved.` and asked the owner
  to type continue. After: "done" is printed only for a passed check; updated
  old expectations in `tests/task-report.test.mjs`,
  `tests/cli-once.test.mjs`, `tests/provider-timeout-failover-2026-12-29.test.mjs`,
  `tests/android-terminal.test.mjs`, `tests/cli-turn.test.mjs` and
  `tests/finish-conclusion.test.mjs`.

### 3. `/split` prompt parsing and shared brief

- `lib/split.mjs:168` rewrites `parseSplitCommand`: it reads only leading
  options (`together`/`team`, `separate`/`solo`, `--model`/`--route`) and takes
  the remainder from its original offset, so newlines and quotes survive.
  Words such as "team", "separate" or "together" inside the prompt are text,
  not flags. A quoted first token is treated as prompt text.
- `lib/split.mjs:528` stores the full brief (no `cleanLine(brief, 1000)` cut).
  `:777` adds `teamBriefSize`; `:782` adds `formatTeamBriefLine` (600-char
  preview plus the real `N chars total; full brief saved` size); `:795`
  `teamBriefFor` keeps the full brief and appends its real size; `:1071`
  `formatTeamBoard` uses the short display. `bin/termux-code.mjs:16444` uses the
  sized line for the team open message.
- Before: `/split together fix "team" separate\nline two` dropped quotes/newlines
  and treated `separate` as a flag; briefs over 1000 chars were truncated with
  no real size shown. After: verbatim prompt and full brief with real size.

### 4. Code blocks and `/model` picker at 40 columns

- `lib/tui.mjs:305-309` wraps every fenced code line through `wrapCodeLine`
  (`lib/tui.mjs:369`); continuation rows use a clear indent and each rendered row
  is at most `cols` wide. Short code indentation is not changed.
- `lib/tui.mjs:603` clips the picker title; `:616` clips the label/badge row;
  `:619` clips the meta row; filter/help rows are clipped to the box width too.
  `pickFallback` (`lib/tui.mjs:669`) wraps long labels/meta at terminal width.
- Measured at 40 columns (local script, same fixture before/after):
  - 93-char fenced code line: before max row **95** (1 row over 40, 2 rows);
    after max row **40** (0 rows over 40, 4 rows).
  - `/model` picker with a long GLM label/meta: before max box row **63**,
    **2 of 4** box rows misaligned; after max row **40**, **0 broken rows**.

### 5. Wait line elapsed time and route switch state

- `lib/work-status.mjs:63,119-123,181`: `createWorkStatus` tracks
  `routeSwitched` and adds `switching()`; `progress()`/`beginStep()` clear it.
  `snapshot()` exposes it.
- `lib/work-status.mjs:237-267` `compactWorkStatusLines` now always includes
  elapsed seconds and a plain stall/switch note, and keeps the line within
  38 columns so narration's two-space indent still fits 40 columns:
  - working example: before `Working on reading src/app.mjs...` (35 total,
    no elapsed) → after `Working on reading src/app.m… (12s)` (37 total);
  - after route switch: before `Continuing on it...` (21 total, no switch
    state) → after `Working... (13s) · route switched` (35 total);
  - stalled: before `Still working on it...` (24 total, no countdown) →
    after `Stalled... (120s) · switch in 45s` (35 total).
- `bin/termux-code.mjs:2926,2947,2963,3022` call `workStatus.switching(...)` on
  route-changing stall/guard/warmup/route-failed events. The narration wait line
  (`lib/narration.mjs:466`) already prefixes status-provider rows with two spaces
  and wraps at `cols - 1`, so these lines stay one row at 40 columns.
- Updated exact old expectations in `tests/work-status.test.mjs`,
  `tests/clean-screen.test.mjs` and the compact wait check in
  `tests/cli-once.test.mjs`.

### 6. `/rewind` picker and wrong-number handling

- `lib/rewind.mjs:702` adds `formatRewindPicker(manifests, {limit})`:
  short numbered lines `<turn>) <module> · N file(s)` (module capped at 18
  chars, each line ≤40). `:714` adds `resolveRewindPick`, which accepts an exact
  checkpoint id or a turn number only; it returns `null` for a list index or
  unknown number.
- `bin/termux-code.mjs:19597-19617`: shows the short picker, resolves by turn/id
  only (no `manifests[n - 1]` fallback), re-asks in an interactive TTY after an
  unmatched turn up to 5 tries, and prints a clear error without rewinding for a
  non-TTY bad value. Prompt still matches `/rewind to turn/` for existing
  secrets-vault tests. `formatRewindList` remains for `/rewind list` and old
  tests.
- Before: a box of long lines and silent fallback to list index on a wrong
  number. After: short numbered picker and explicit re-ask/error.

### 7. `/loop` durations and verbatim goal

- `lib/autopilot.mjs:42-67` `parseDuration` normalizes word units
  (`hours?`/`hrs?`, `minutes?`/`mins?`, `seconds?`/`secs?`, including attached
  forms like `30min`) before the compact parser.
- `lib/autopilot.mjs:72` adds `parseLoopCommand(input)`: consumes only the
  leading duration (word, compact, or bare number) and returns the remainder
  verbatim (internal newlines and quotes preserved). `bin/termux-code.mjs:20120`
  uses it for `/loop`; an empty goal such as `/loop 1 hour` prints usage instead
  of running one minute with the goal `hour`.
- Verified: `30 minutes` / `30min` → 1,800,000 ms; `1 hour` / `1h` →
  3,600,000 ms; `90s` → 90,000 ms; `1h30m` → 5,400,000 ms; goal
  `fix tests\nplus "quoted" words` stays verbatim.

### 8. Failed-route line

- `lib/clean-screen.mjs:359` adds `shortRouteLabel` (known long model ids map to
  short labels such as `GLM Steam`, `DeepSeek Flash`, `GLM Flash`, `Judas`;
  short routes like `horde/slow` stay unchanged; unknown long ids are capped).
  `:381` adds plain wrapping; `:406` `noAnswerProgressLine` takes `cols` and
  wraps when given, dedupes the step prefix (`step 2 of 5` is not printed as
  `step step 2 of 5`), and uses short route labels.
- `bin/termux-code.mjs:2789-2793`: on a real terminal (columns available) passes
  `width() - 2` as `cols` and indents every wrapped row by two spaces; piped
  output without columns keeps the single-line form used by existing CLI tests.
- At 40 columns the test line wraps into rows ≤40, shows `step 2 of 5` once,
  `horde/GLM Steam (timeout)`, and `abliteratedai/DeepSeek Flash (no reply)`
  with no raw long ids.

### 9. Typing after a 100k paste

- `lib/line-editor.mjs:113` stores `chunkCache`; `:679` `cachedLineChunks`
  reuses cached chunks before the first changed character and only re-chunks
  from the chunk holding that character (typing at the end touches only the
  tail chunk). `:726` `render()` sums cached chunk counts for the total rows,
  then builds only the visible window of rows around the cursor.
- Measured locally at 80 columns, 108,500-char paste, 20 typed keys, same
  fixture before/after:
  - before: **595.1 ms** for 20 keys, no chunk cache;
  - after: **4.5 ms** for 20 keys (~132× faster on this VM), buffer intact,
    1,459 cached chunks. Timing is a single VM measurement and varies with load.

## Verification

- Required full suite:
  `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`
  - Final run: **exit 0, 5,131 tests / 635 suites, 5,131 pass, 0 fail**
    (`duration_ms` 500,085.63).
  - An earlier run had 6 failures in two old clean-screen helper assertions
    (`tests/cli-turn.test.mjs`, `tests/finish-conclusion.test.mjs`) that still
    expected the misleading `Done:` line for unverified endings. Those helpers
    were updated to the new honest wording; the two suites then passed and the
    full suite was rerun cleanly.
- `benchmarks/pentest-report.md` changes generated by the test run were
  reverted; not part of this round.
- Real HOME tree hash:
  `find "$HOME/.termux-code" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum`
  = `590c6942f4d4fe1053b237b592eaa63d1845294d066e0513b9de654672bb437e`
  (matches baseline). A direct focused `node --test` run (outside
  `scripts/run-tests.mjs` temp HOME) wrote `no-signup-caps.json` and
  `last-crash.json`; restored the pre-run caps copy
  (`/tmp/r11-caps-ledger.json`, same sha as `/tmp/r10-restore-check.json`) and
  removed the test-created crash file, then re-verified the exact hash.
  Full-suite runs used the runner's isolated temp HOME.
- `git diff --name-only -- workers/`: empty.

## Not run on a real phone

- No real Termux/Android device or 40-column phone terminal was available; code
  wrapping, picker box alignment, 40-column wait/no-answer lines and the line
  editor were measured with fake TTY/output and local scripts, not on a device
  screen.
- No live interactive PTY session was run for the long-paste staging notice or
  the `/rewind` re-ask loop; these are covered by the staging/resolve helpers,
  unit tests, source-path checks and the non-TTY CLI tests, not by a real phone
  TTY.
- No live provider calls, live Horde queue waits or live `/loop` autopilot run
  were executed; all duration/route/status behavior was proven with local fake
  routes and tests.
