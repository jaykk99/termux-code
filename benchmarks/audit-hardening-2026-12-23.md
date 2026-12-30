# Audit and hardening of D1–D10 parity code — 2026-12-23

Start commit: `190c173726016656badc2e6aac4bdcd281ea07b4` (`main`).
Hardening commit: this change on `main` (see final report / `git log`).
Scope: adversarial audit of the parity modules and their `bin/termux-code.mjs`
call sites, fixes with regression tests, the first-slice checkpoint save bug,
and a defaults guard. No refusal, censorship or provider/model safety logic
was changed; no approval gate was added.

## Network check

`curl -s -o /dev/null -w '%{http_code}' --max-time 8 https://api.horde.ai/api/v2/status/models`
returned `000` with curl exit `6` (could not resolve host). No live network or
real-model run was possible; all proof below is local.

## Audit table

| Finding (what is wrong) | file:line (before fix) | What a user sees | Fix | Test |
|---|---|---|---|---|
| Oversize checkpoint shrink never bounded `buildState` (or trimmed `thinkingNotes.files/checks` far enough); a large Unicode build state exceeded `CHECKPOINT_LIMIT` and returned `null`. | `lib/task-checkpoint.mjs:244-340` (now `:245-359`) | `[recovery] Task checkpoint could not be saved in this workspace.` on big/late runs; resume loses the task. | Byte-accurate shrink now bounds `buildState` plan/landed, thinking notes, prompt (staged atomically), and finally drops optional fields; returns detailed success/failure. | `tests/audit-hardening.test.mjs` "checkpoint saves an oversize multibyte buildState…" (fails before: returned `null`). |
| Checkpoint write failure reason and path were discarded (`catch { return null }`); prompt staging used non-atomic write; `.bak` copy could be torn. | `lib/task-checkpoint.mjs:244-340`, `bin/termux-code.mjs:2794` | Generic failure line with no path or reason; user cannot tell if disk is full, `.termux-code` is a file/symlink, or record is too large. | `writeTaskCheckpointDetailed` returns `{ok,path,error}`; `checkpointFailureLine` prints one line naming path + reason and says state stays in memory. Prompt staging/bak now atomic. | `tests/audit-hardening.test.mjs` "checkpoint failure reports exact path and reason"; existing `tests/long-turn.test.mjs` still passes. |
| State files were written directly or with fixed `.{pid}.tmp` names: plugin state, output style settings, plan files, rewind blobs/manifest/log/conversation, MCP project state, web evidence, auto-memory, background registry, run records/report. Kill mid-write could half-write/corrupt or collide. | `lib/plugins.mjs:150-154`; `lib/output-styles.mjs:103-106`; `lib/plan-file.mjs:96-99,130-138`; `lib/rewind.mjs:275,289,313,371-373,443`; `lib/mcp-manager.mjs:180-185`; `lib/web-evidence.mjs:59-61`; `lib/auto-memory.mjs:88-90,207-210`; `lib/background.mjs:212-235`; `lib/runs.mjs:48-56,273` | Corrupt JSON after crash, lost state, or temp-file collision between processes. | Added `lib/atomic-write.mjs`: unique sibling temp (`wx`), write, rename; used by all listed writers. Rewind restore uses UUID temp; registry chain recovers after a failed write. | `tests/audit-hardening.test.mjs` corrupt rewind blob test and no-`.tmp` assertion; atomicity under SIGKILL cannot be simulated deterministically in-process (shared helper used consistently, existing persistence tests pass). |
| Rewind reused an existing blob by `fs.access` without checking its content; a corrupted blob stayed corrupt forever. | `lib/rewind.mjs:275` | Restore brings back corrupt/wrong content after an interrupted prior write. | Existing blob is read and SHA-256 checked against its name before reuse; mismatched blobs are atomically rewritten. | `tests/audit-hardening.test.mjs` "rewind does not reuse a corrupted content-addressed blob" (fails before: blob stays `corrupt`). |
| MCP server names with `__` or trailing `_` were accepted by the manager/loader but `parseQualified` split them wrongly (`mcp__foo__bar__tool` routed server `foo`, tool `bar__tool`). | `lib/mcp-manager.mjs:25-42`; `lib/mcp.mjs:30-33,538-548` | Tools from a validly named server call the wrong server/tool. | `isQualifiedServerName` rejects `__`, trailing `_` and `mcp__`; both manager validation and config loading reject/skip with an error; single `_` remains valid. | `tests/audit-hardening.test.mjs` "MCP server names containing __ or trailing _…"; existing `tests/mcp.test.mjs` underscore cases pass. |
| Command `@path` include followed symlinks, including an intermediate symlinked directory escaping the workspace. | `lib/commands.mjs:273-315` (now `:273-310`) | `@docs/secret.md` in a command reads a file outside the project. | Component-by-component `lstat` rejects symlinks; final open uses `O_NOFOLLOW | O_NONBLOCK` and verifies regular file. | `tests/audit-hardening.test.mjs` "command @include rejects a symlinked directory…" (fails before: secret included). |
| Auto-memory `@import` checked only the final `O_NOFOLLOW`; a symlinked intermediate directory escaped root. | `lib/auto-memory.mjs:107-117` | Memory import pulls outside file contents into system context. | Each path component is `lstat` checked before `readSafe`. | `tests/audit-hardening.test.mjs` "auto-memory rejects an @import through a symlinked intermediate directory" (fails before: secret included). |
| Plugin manifest `resolveInside` only checked the path string; symlinked `commands`/`skills`/hooks paths escaped the plugin folder. Manifest read used `fs.stat` (followed symlink). | `lib/plugins.mjs:31-61,64-116` | A local plugin can load commands/skills/hooks from outside its own folder, overriding expected plugin content. | `resolveInside` walks components with `lstat` and rejects symlinks; manifest read uses `lstat`; default dirs/files must be real (non-symlink). | `tests/audit-hardening.test.mjs` "plugin manifest rejects a symlinked commands path…". |
| Skills `SKILL.md` read followed symlinks (direct skill file and later `read_skill` load); skills root path used `stat`. | `lib/skills.mjs:66-100,194-204` | A symlinked `SKILL.md` can expose outside files as skill instructions. | `lstat` checks reject symlink/non-regular skills roots and `SKILL.md` files on scan and by-name read. | Path-containment pattern covered by command/plugin/auto-memory symlink tests; skills tests (`parity-d4`) pass. |
| Isolated subagent worktree edits were silently discarded when the worktree was removed; parent got only a "done" summary. | `lib/subagent-runner.mjs:120-151,174-190` | Parent thinks files changed, but parent workspace is unchanged and the worktree is deleted. | `detectWorktreeChanges` reports changed paths (`git status` for worktrees, tree diff for temp copies); result and background task summary warn "not merged into the parent workspace" and name files. Existing cleanup contract kept. | `tests/audit-hardening.test.mjs` "isolated subagent worktree edits are reported as unmerged…"; existing `subagent-v2` batch test passes. |
| Subagent `hooks:` string (`PreToolUse:/tmp/h.mjs`) was accepted by the parser but ignored by the CLI (only object/false were handled). | `lib/subagent-config.mjs:75-81`; `bin/termux-code.mjs:11525-11527` | A declared subagent hook never runs, with no warning. | `parseAgentHooks` parses `false`, `true`, JSON map, or `Event:command[,Event:command]`; invalid specs warn and disable hooks instead of silently dropping. | `tests/audit-hardening.test.mjs` "subagent hooks string Event:command is parsed…". |
| `runPreHooks` dropped `statuses`/`warnings`; CLI hook calls never passed `onStatus`, so `statusMessage` was never shown; Stop/Post/Pre hooks all affected. | `lib/hooks.mjs:419-424`; `bin/termux-code.mjs:7142,7323,7332,4915` | Hook progress messages configured by the owner never appear. | `runPreHooks` returns non-empty statuses/warnings (keeps old shape when empty); all CLI Pre/Post/Stop hook calls pass `onStatus: hookWarn`. | `tests/audit-hardening.test.mjs` "runPreHooks returns and reports statusMessage statuses"; `tests/hooks-v2.test.mjs` passes. |
| `startBackground` checked `child.pid` without attaching a child `error` listener; missing shell emitted an unhandled `error` event. | `lib/background.mjs:255-305` | CLI crashes with an unhandled error instead of a clean "shell could not start" message; log file left behind. | Listeners attach immediately; waits for `spawn`/`error`; clean error removes log; registry write chain recovers from failures. | `tests/audit-hardening.test.mjs` "startBackground handles a missing shell…" (subprocess; fails before: crashes non-zero). |
| Detached run attached child `error` listener only after `await updateRunRecord`; fast spawn failure could be unhandled/overwritten. | `lib/runs.mjs:150-198` | Detached start can crash or lose failure state. | Listener and spawn promise attach before any await; spawn error records `failed/not_started`; run reports/report writes atomic. | `tests/headless-runs.test.mjs` D6 detached/stop suite passes; race cannot be forced deterministically with real `node` binary (clear reason no dedicated mock-spawn test). |
| `updatePlanStep` was imported in the CLI but unreachable; `/plan check <id> <n>` was treated as a new plan task; updating also rewrote `Created:`. | `lib/plan-file.mjs:127-145,153-190`; `bin/termux-code.mjs:12472-12514` | No CLI way to tick a plan step; calling update directly changes creation time. | `/plan check|done|step <id> <n>` dispatches `updatePlanStep` and updates todos; `Created:` is preserved; help lists it. | `tests/audit-hardening.test.mjs` "planInput /plan check <id> <n>…" (fails before: kind `plan`). |
| Custom command `allowed-tools` was parsed and printed but never applied to the turn; it was not enforced on dispatch/completion. | `bin/termux-code.mjs:14365-14378,14480-14532` | A command declaring `allowed-tools: read_file` can still run other tools. | Per-turn `commandAllowed` intersects command allow-list with `--allowed-tools`; passes it as `allowedTools` and uses `inToolScope` for that turn's completions. | Parser covered by `tests/commands.test.mjs`; CLI REPL TTY wiring has no reproducible non-interactive harness (piped stdin is one-shot by design), verified by syntax check and existing CLI tests. |
| Startup loaded commands/agents/hooks/memory with default `os.homedir()` while reload paths used `HOME_DIR`; startup warnings from hooks/commands were labeled `[plugins/skills]`. | `bin/termux-code.mjs:10293-10306,10490,10738-10739,11514,13355,13467-13535` | With custom `HOME`, startup and `/doctor`/reload read different user commands/agents/hooks/memory; misleading warning label. | All loads/actions pass `{home: HOME_DIR}`; warning label is `[startup]`. | CLI tests set `HOME`; library homes are covered by `memory-v2`; no dedicated custom-HOME startup test (covered by existing CLI test suite behavior). |

Reviewed with no additional confirmed defect found in `lib/headless.mjs`,
`lib/tool-schema.mjs`, `lib/agents.mjs`, `lib/hooks-events.mjs`,
`lib/hooks-http.mjs`, `lib/web.mjs` reachable paths, and existing overrides
(plugin safety keys, reserved built-ins, MCP prompt clash rejection) remain
covered by existing tests.

## Checkpoint bug update

The failure after the first slice of a long real run could not be reproduced
against a writable local workspace: normal, auto-continue and 46-step simulated
turns saved successfully. The audit found the two concrete paths that turn a
checkpoint into the generic error:

1. **Oversize record returned `null`** — `buildState` was never included in the
   shrink loop, and byte size was checked against characters/partially trimmed
   structures; a large build state (especially multibyte) or untrimmed
   `thinkingNotes` could stay above `CHECKPOINT_LIMIT`, so `writeTaskCheckpoint`
   returned `null` and the CLI printed the generic line.
2. **Write failures were swallowed** — `catch { return null }` lost the path
   and reason, so an unwritable workspace, a `.termux-code` file/symlink, or a
   full disk all produced the same vague message with no path.

Fix: `writeTaskCheckpointDetailed` now bounds `buildState` (plan/landed) and
thinking notes, stages the full prompt atomically, shrinks in UTF-8 bytes and
returns `{ok, path, error}`. The CLI prints one clear line via
`checkpointFailureLine`: `[recovery] Task checkpoint could not be saved at <path> (<reason>); continuing with state in memory.`
In-memory turn state is untouched and the turn keeps running. Successful saves
still fsync, keep `.bak`, and atomically rename.

## Defaults guard

`tests/defaults-guard.test.mjs` runs one plain scenario with no parity flags
and asserts:

- default output style is `normal` (`loadOutputStyle` + normal style note), no
  settings file written;
- no skills exist -> no skill index (`skillsNoteForPrompt` is empty, no skills
  directory created);
- no MCP servers configured -> no servers, no errors, `connectAll` returns no
  work, no MCP state file;
- no plugin enabled -> no plugins/commands/skills/hooks loaded, no plugin state
  file;
- default provider order is unchanged: `freeai/free-ai`, `horde/any`,
  `venice-guest/deepseek-v4-1-flash-uncensored`,
  `venice-guest/olafangensan-glm-4.7-flash-heretic`,
  `venice-guest/venice-uncensored-1-2`, and the pinned `PROVIDERS` key order.

## Verification

- New focused run: `node --test tests/audit-hardening.test.mjs tests/defaults-guard.test.mjs tests/hooks-v2.test.mjs` -> 25 pass / 0 fail.
- Focused regression set (headless, mcp, rewind, memory, subagent, plan, parity,
  hooks) passed, including `tests/headless-runs.test.mjs` 4/4.
- Full suite: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` -> 3388 tests /
  542 suites, 3388 pass, 0 fail, exit 0 (753 s).
- `benchmarks/pentest-report.md` regenerated by the suite was reverted before
  commit.

## Still unproven without a network

Real provider/model runs (including an actual long first slice on a live
model, real Horde/Venice responses, and remote MCP/web fetch behavior) remain
unproven locally; the checkpoint fix and all parity regressions are proven only
against local tests and simulated turns.
