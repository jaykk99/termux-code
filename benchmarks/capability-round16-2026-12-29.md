# Capability round 16 — 2026-12-29

Start commit: `cdf1ac9` (round 15 push). All code, tests and reports below are app changes for
`jaykk99/termux-code`; `workers/` and owner commits were left alone. No refusal/censorship logic,
no approval prompts, no IP/VPN/browser rotation, and no live provider runs (the shared AbliteratedAI
allowance was not spent).

## 1. Subagent worktree edits are merged into the parent

- `lib/subagent-runner.mjs:120` — `cleanupOrphanWorktrees` removes stale isolated worktree directories
  older than 24h and prunes git worktree metadata. Called on startup at `bin/termux-code.mjs:13873`.
- `lib/subagent-runner.mjs:287` — `mergeIsolatedWorktreeChanges` compares changed worktree files with
  the parent and the base (git HEAD for git worktrees, temp-copy baseline digests otherwise), merges
  safe edits into the parent, keeps the parent version on conflict (never overwrites parent edits),
  keeps the worktree and reports conflicts, and removes the worktree after a clean merge.
- `lib/subagent-runner.mjs:363` — batch applies the merge and annotates results with
  `worktreeMerged` / `worktreeWarning` / kept worktree path; the merge is serialized per parent.
- `lib/subagent-runner.mjs:480` — durable task manager stores jobs under `.termux-code/tasks/*.json`
  and marks previously `running` jobs as `interrupted` on restart; `resume(id)` (`:577`) and
  `resumeInterrupted()` (`:598`) requeue them, `cancel(id)` (`:563`) aborts and records cancellation,
  and `status(id)` (`:555`) / `list()` report state. Finish `onDone` prints a one-line summary
  (`bin/termux-code.mjs:16916`); `/tasks status|cancel|resume` is wired in the REPL
  (`bin/termux-code.mjs:16432`). Cancel signals are preserved through the worker
  (`bin/termux-code.mjs:16901`).
- `lib/wake-lock.mjs:15,30,53,82` — Termux detection, `wakeLockSetting`, `acquireWakeLock` /
  `releaseWakeLock`, and `withWakeLock`. Defaults on for Termux; `wakeLock: false` in config or
  `TERMUX_CODE_WAKE_LOCK=off` disables. Re-exported from `lib/device.mjs:19`. All four `turn()` call
  sites are wrapped: `bin/termux-code.mjs:16835,17073,17629,20269`.
- Tests:
  - `round16: isolated subagent writes two files into the parent and reports a clash without losing either side` (`tests/capability-round16-2026-12-29.test.mjs:60`)
  - `round16: orphan worktrees are cleaned on startup and fresh ones are left alone` (`tests/capability-round16-2026-12-29.test.mjs:98`)
  - Updated old expectations in `tests/subagent-v2.test.mjs`, `tests/audit-hardening.test.mjs` and
    `tests/audit-455.test.mjs` to the merged-worktree behavior (including the extra base-read git call).
- Not run live: no live model subagent call; merge/conflict/orphan cleanup used local git and temp-copy
  fixtures; no real phone worktree or owner repo was modified.

## 2. Model-accessible memory topics

- `lib/auto-memory.mjs:173` — `readMemoryTopic` returns a bounded topic read (12 KB cap).
- `lib/auto-memory.mjs:220` — `saveAutoMemoryFact` saves a fact to `MEMORY.md` (or `<topic>.md` when a
  topic is given) and returns the file path; facts are saved only on an explicit call.
- `lib/frontier.mjs:1153` — `runRemember` handles `topics`, `read_topic`/`topic`
  (`:1186`), and `save` (`:1193`); schema at `lib/frontier.mjs:1711`. Tool context now receives
  `home: HOME_DIR` in `bin/termux-code.mjs:10299`.
- Test: `round16: remember tool reads a bounded topic, saves a fact, and session B sees it after compaction`
  (`tests/capability-round16-2026-12-29.test.mjs:119`).
- Not run live: no provider model call; session B was simulated by a fresh project-instructions load
  after `compactInPlace`, and the bounded read was checked directly.

## 3. Structured hooks

- `lib/hooks.mjs:371` — `validateHookSchema` validates hook-returned input against the tool schema's
  required/type/enum/range rules; `:405` parses structured JSON from `hookSpecificOutput` or top-level.
- `lib/hooks.mjs:428` — `runEventHooks` accumulates `additionalContext` and applies/validates
  `updatedInput`; `:554` `runPreHooks` returns `{args, context, ...}`; `:573,617,628`
  `runPostHooksResult` replaces tool results with a string `result`/`updatedResult`/`replacement`/
  `tool_response`. Malformed JSON or invalid fields warn once and are ignored.
- `bin/termux-code.mjs:10218` passes `TOOL_SCHEMA`, excluded-path and blocked-command validation into
  pre-hooks; `:10419`/`:10429` prepend `[hook context]` to the tool result. Existing exit-2 block
  behavior is unchanged.
- Tests:
  - `round16: PreToolUse structured output changes checked tool input and adds context; bad output warns and is ignored` (`tests/capability-round16-2026-12-29.test.mjs:259`)
  - `round16: turn applies PreToolUse input changes and context, and PostToolUse result replacement` (`tests/capability-round16-2026-12-29.test.mjs:309`)
- Not run live: hooks were local node command scripts; no HTTP prompt-handler structured-hook run and
  no live model run.

## 4. Skill supporting files and `/skill`

- `lib/skills.mjs:208` — `listSupportingFiles` lists up to 40 files to depth 3, skipping symlinks.
- `lib/skills.mjs:237` — `readSupportingFile` reads one supporting file with a 20 KB bound and path
  containment; `:269` `readSkillByName` accepts `file`; `:320` `formatSkillResult` formats the skill
  body plus supporting-file list; `:336` `resolveSkillSlash` resolves `/skill <name> [args]` without
  overriding built-ins.
- `lib/tools.mjs:130` — `read_skill` schema gains optional `file`; dispatch at `:2567`. Bin context
  `readSkill` at `bin/termux-code.mjs:10379`. `/skill` help entry at `:13459`, middleware/resolver at
  `:16483`, mid-task/main dispatch at `:16502,16631,20099`; skill commands cannot shadow built-ins or
  add approval behavior.
- Test: `round16: skills expose bounded supporting files, owner helpers read and run through tools, and /skill runs them`
  (`tests/capability-round16-2026-12-29.test.mjs:347`).
- Not run live: no live model `/skill` turn; the test runs the owner helper with local `node` through
  the bash tool and checks `/skill` prompt expansion directly; no real owner SSH skill was loaded.

## Test result

- Focused round 16 and affected suites: 23/23 passed after the final edits (round 16 file 8/8; also
  78/78 in the earlier focused batch covering subagent, memory, hooks, device, round 14/15 and audit3).
- Full command required by the brief:
  `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`
  - First full run after the feature edits: 5113 tests, 5111 pass, 2 old tests expecting the pre-round-16
    "unmerged, left in parent absent" worktree behavior failed; both tests were updated to assert the
    new merged behavior and pass in the focused re-run.
  - Final full run after those test updates: 5113 tests, 635 suites, 5113 pass, 0 fail
    (`/tmp/round16-full2.log`, 503489 ms); no live provider route was invoked by the suite.
- Every new test exercises code added in this round and fails on start commit `cdf1ac9` (missing
  `lib/wake-lock.mjs` / new exports, unknown `remember` actions, no durable task registry, no structured
  hook output, no skill supporting-file API or `/skill` resolver).
- Real HOME isolation: `find "$HOME/.termux-code" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum`
  stayed `590c6942f4d4fe1053b237b592eaa63d1845294d066e0513b9de654672bb437e`. `git diff -- workers/` is empty.
  `benchmarks/pentest-report.md` changes produced by the test suite were reverted and are not part of this round.
