# Error handling, short honest replies, and multi-file build finish — 2026-12-23

Start commit: `34bf618a6627b2cab66f63571d33ec2fef3b9fa2` (`main`).
Scope: owner bug report (three items) plus regression tests, a real keyless
multi-file build, and a full-suite run. No model/provider refusal or censorship
logic was changed. No keys, signup, y/N prompt or approval gate was added.

## 1) Not-done error summary: full path, full reason, no wall

### Where the bad line came from

- `lib/not-done.mjs` (`buildDoneNotDone`) built `resolve open error: ...` by
  cleaning each open error to 160 chars and repeating up to 8 rows.
- `buildSelfReview()` then used `joinShort()`, which kept the first 2 items,
  cut each to 80 chars, and appended `and N more`. That produced the owner's
  `... and 9 more` wall.
- `lib/completion-state.mjs` had the same 160-char `resolve open error` cut.
- `lib/run-errors.mjs` built app errors as
  `app error in <tool>: path not found: <target>` (or a truncated plain line),
  then appended `· detail: module=... code=...`. A later cap cut `module=` to
  `modul`. That is where `detail: modul` came from.
- `lib/error-clarity.mjs` (`formatRunErrorEntry`) printed an app-bug line for
  missing paths and used a 260-char cap.
- `c/bin` and `d/bin` were the actual `path` arguments sent by the model.
  No repo code turns a project path into `c/bin` or `d/bin`; `list_dir`
  received the model's argument unchanged and looked inside the project root.
  The fix now says that plainly: what path was looked for, that it was looked
  for inside the project folder, and that a drive-letter-looking path has no
  drive letters here, so the caller should use a path relative to the project
  root (for example `bin/...`) or run `list_dir "."`.

### What changed

- `lib/error-clarity.mjs`: raised caps (260 -> 700/800/900); added
  `formatOpenProblem()` and `collapseOpenProblems()`. A missing path now reads:
  `list_dir looked for path "c/bin" inside the project folder, but it does not
  exist there — "c/bin" looks like a drive-letter path; this project has no
  drive letters. Use a path relative to the project root instead, for example
  "bin/...", or run list_dir "." to see the real names` plus the real tool hint
  (`Did you mean: ...` / folder listing) when present.
- `lib/run-errors.mjs`: path misses are reported as `path not found in <tool>`
  with the real full path and cause, not as `app error in ...`; the `detail:
  module=...` suffix is gone from the plain line (the structured JSON/log still
  keeps category/code/module/route detail). Repeated identical errors collapse
  to one row with `×N`.
- `lib/not-done.mjs`, `lib/completion-state.mjs`, `lib/task-report.mjs`:
  open errors collapse first, show the full problem, keep a count for
  duplicates, and no longer slice to 8, cut to 80/160 chars, or add an
  `and 9 more` wall. Up to 4 distinct items join with names; a long list stays
  compact and points to the full Not done list.

### Regression tests

`tests/error-handling-replies.test.mjs`:

- 6 identical `list_dir c/bin` and 5 identical `list_dir d/bin` failures ->
  exactly two open rows, counts 6 and 5, full paths and `Did you mean` hints
  present, `×6`/`×5` in the summary, no `app error in list_dir`, no
  `detail: modul`, no `and N more`.
- a long real path (>160 chars) stays whole in `formatOpenProblem`.

## 2) Short plain replies like texting

- New `lib/reply-guard.mjs`:
  - `plainUpdateText()`: 1-2 plain lines (default max 180 chars), strips
    markdown, plan/step filler, closing filler, repeated lines and promises.
  - `formatFinalReply()`: 1-2 plain lines (default max 240 chars), strips
    promise lines always, strips done/pass claims when the check has not
    passed, and adds `Still missing: ...` from the real unmet items.
  - `stripPromiseLines()`, `stripDoneClaims()`, `hasDoneClaim()`,
    `isPromiseLine()`.
- `bin/termux-code.mjs`: intermediate model updates, model preambles and final
  answers (interactive and one-shot JSON/stream-json/text) go through the
  guard. Interview question lists and local deterministic command output
  (`metrics.localLane`) are kept intact because they are data/questions, not a
  chat summary.
- `lib/agent.mjs` and `lib/output-styles.mjs` normal style now ask for one or
  two short plain lines, no markdown/essays/plan repeats/jargon.
- CLI status lines in `lib/narration.mjs` were intentionally left alone:
  plan progress and `Check passed/failed` are real CLI facts, not model
  summary prose. A full-suite run caught that over-filtering and it was
  reverted.

### Regression tests

- `plainUpdateText` on a long markdown plan essay -> 1-2 lines, <=180 chars,
  no markdown/filler/promise.
- `formatFinalReply` on `All done! This will work. The tests pass...` without
  a passed check -> no done/promise/pass claim, has `Still missing: ...`.
- verified=true allows `Done`.
- promise lines removed from normal updates.
- existing `tests/cli-once.test.mjs` short answers and interview question list
  still pass unchanged.

## 3) No false Done, and multi-file builds land all files and finish

### Changes

- `lib/not-done.mjs` (`buildSelfReview`):
  - `Done` is shown only when `completionState === verified`, the turn outcome
    is verified, and `notDone` is empty.
  - Otherwise the verdict is `Not done: missing ...` naming the real remaining
    items, with no `and N more` wall and no 80-char cuts.
  - Reply guard also removes false done/pass claims from final text.
- `bin/termux-code.mjs` multi-file durable state:
  - A prompt naming 4+ files that is not a big-build / staged contract /
    DELIVERABLE contract now gets a durable build state seeded from the named
    files. Writes persist landed files after every step; resume reads
    `build-state.json`, points at the next unfinished file, and marks the plan
    steps done.
  - A durable plan of 4+ named files drives the task checklist on fresh and
    resumed slices, so the finish verdict counts every landed file.
  - Landed-rewrite/read holds apply to real resumes (`resumingDurableBuild`) or
    20+ module builds, so a resumed run cannot restart landed files while an
    in-slice edit still works.
  - 79-module resume test (`tests/build-state-79.test.mjs`) still passes:
    53/79 -> remaining 26 across slices -> `Checked: 79 of 79 done, task
    complete and verified`, `Done: all items verified`, error scan 0.
- New regression test in `tests/error-handling-replies.test.mjs`: a 5-file
  named build with no big-build size gets durable state after slice 1 (2/5
  landed, next `gamma.mjs`), a resumed rewrite of landed `alpha.mjs` is held,
  the remaining files land, `node --test run.test.mjs` passes, and the run
  ends `Checked: 5 of 5 done, task complete and verified` with build state
  `plan 5 / landed 5 / next null / phase verified`.

### Real keyless multi-file build (before / after)

Before (owner report): after about 2 hours of coding the build had landed only
**3 files**.

After (real keyless run, 2026-12-23, no keys, no stub):

- Prompt: `benchmarks/multifile-build-prompt-2026-12-23.txt` (855 chars),
  asks for exactly 6 files: `add.mjs`, `sub.mjs`, `mul.mjs`, `div.mjs`,
  `run.test.mjs`, `README.md`, with exact import lines and at least 6
  `node:test` + `node:assert/strict` tests.
- Command:

  ```sh
  cd /tmp/real-build-6/project
  HOME=/tmp/real-build-6/home \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  TERMUX_CODE_NO_UPDATE=1 GIT_TERMINAL_PROMPT=0 \
  node bin/termux-code.mjs --json --verbose --model any \
    -C /tmp/real-build-6/project \
    --max-turns 40 --timeout 100 --provider-wait 180 --outage-wait 0 \
    --build-budget 360 -p - < /tmp/real-build-6/prompt.txt
  ```

  (Run from the repo root with the absolute path to `bin/termux-code.mjs`;
  `VENICE_GUEST_ENDPOINT` was pointed at a dead localhost port so the Venice
  guest daily cap could not be spent. The run used the real keyless
  `horde/any` route; Horde job IDs include `e5db1960-2537-4a73-be26-37af301119d6`,
  `0fd4c9ef-20b2-4649-a819-a55d90d3f65b`,
  `d0410404-662a-4a5d-85af-ea4f712bd2b8`,
  `865ce677-0bd4-4217-972c-40dc0b0d254a`,
  `289e5f9f-906c-466d-9a8b-8d0e1b8892ef`.)
- Result: exit **0**, **2m55s**, 12 tool calls, 15 model calls, 0 errors.
- Files on disk: **7** in the project (`add.mjs`, `sub.mjs`, `mul.mjs`,
  `div.mjs`, `run.test.mjs`, `README.md` plus the local `package.json`
  scaffold). Requested files landed: **6 of 6** (before: 3 files after 2h).
  Build state: `plan 6, landed 6, next null, phase verified`.
- Independent check: `node --test run.test.mjs` -> **6 tests, 6 pass, 0 fail**.
- Completion state: **verified** (`independent check passed: node --test
  run.test.mjs`), verdict `Done: all items verified`, answer:
  `Done. A project check passed after the last edit. Changed: add.mjs, sub.mjs,
  mul.mjs, div.mjs, run.test.mjs, README.md.`
- Final report summary: `Files: 6 changed, 66 lines in them now`, `Checks: 1
  run, 1 passed, 0 failed`, `Errors: 0`, `stopped: everything done and
  verified`.

Earlier real attempt kept as evidence (not counted as the after finish): an
8-file keyless prompt (`calc-add.mjs` .. `README.md`) on `horde/any` landed
all **8 requested files** (plus `.termux-code` state), auto-continued into a
fresh slice after the 360s budget and resumed from durable state (`next:
gamma.mjs` in the 5-file test; all 8 landed in the 8-file run), but a weak
Horde worker wrote a broken `run.test.mjs` (imported missing `expect` and
`./math.mjs`) and did not fix it before being stopped at 16m; it was therefore
NOT finished and is reported as PARTIAL, not Done.

## Commands and test results

Focused checks on the changed areas:

```sh
VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test \
  tests/error-handling-replies.test.mjs tests/cli-turn.test.mjs \
  tests/cli-once.test.mjs tests/not-done-autocontinue.test.mjs \
  tests/build-state-79.test.mjs tests/run-never-stops.test.mjs
```

Result: **188 tests, 188 pass, 0 fail**.

Other focused suites:

```sh
VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test \
  tests/error-handling-replies.test.mjs tests/cli-turn.test.mjs \
  tests/narration.test.mjs tests/finish-conclusion.test.mjs \
  tests/hookwatch-lite-phases.test.mjs
```

Result: **151 tests, 151 pass, 0 fail**.

Full suite:

```sh
VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Result (exit 1): **3436 tests, 550 suites, 3435 pass, 1 fail**, duration
665,900 ms (11m06s).

The one failure was in `tests/read-write-misses.test.mjs`:

- `turn loop: miss pile and malformed edits recover on a quiet screen` /
  `3 nonexistent reads then a nested write finishes verified, no raw error
  pile` — after the first fix, the longer plain path line carried the raw
  tool wording `File not found (ENOENT)` into the report, and the test
  correctly requires no raw `File not found`/`ENOENT` on the screen.
- Fixed in `lib/run-errors.mjs` by stripping the raw `File not found
  (ENOENT)` / `ENOENT` wording from the plain path line while keeping the
  full path, cause and next step. Re-ran the failing test: **1 pass, 0 fail**;
  re-ran `tests/error-handling-replies.test.mjs`,
  `tests/read-write-misses.test.mjs`, `tests/error-clarity.test.mjs`,
  `tests/run-never-stops.test.mjs`: **41 pass, 0 fail**. The full suite was
  not re-run a second time after this one-line wording fix.

Two other test files that are not part of the `npm test` list
(`tests/finish-checks.test.mjs` and the new
`tests/error-handling-replies.test.mjs`) were run separately. The new file
passes. `tests/finish-checks.test.mjs` has two failures that also fail on
clean `HEAD` (34bf618) in a detached worktree without these changes:

1. `huge-prompt contract names exact deliverables, required checks and only
   needed sections` — `AssertionError: 01-inventory-invoicing-spec.txt Horde
   prompt carries the outline`.
2. `scripted turn gives one repair instruction then stops honestly instead of
   faking a pass` — stop reason is `request_lines_unmet` (self-check) instead
   of expected `finish_check_failed`.

These are reported, not hidden; they are pre-existing on `HEAD` and not
caused by this change.

## What I did / what I need from the owner

- Fixed the not-done error builder: one plain line per distinct real problem
  with the full path, full reason, folder guidance, duplicate count, and no
  truncated `detail: modul` or `and N more` wall; added regression tests.
- Added the reply guard and prompt rules: short plain 1-2 line replies,
  promise lines removed, false done claims removed unless the independent check
  passed; kept local command output and interview questions intact.
- Made multi-file builds use durable build state across slices and added a
  regression test; ran a real keyless 6-file build that landed 6/6 requested
  files and finished verified in 2m55s (from 3 files after 2h before).
- Ran the full suite and reported every failure, including two that already
  fail on clean `HEAD`.

Nothing is blocked from the owner. If you want the 8-file attempt's weak-worker
failure driven to a verified finish too, it needs a stronger/faster keyless
model; the 6-file real run above already proves the multi-file path finishes
verified.
