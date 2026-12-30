# Parity D branch landing + D4 report — 2026-12-22 (landed 2026-12-23)

Branch under test: `parity-d1-d5` at `823492ed771be75e8274c08ca647634c707a0b06`
("Implement Claude parity slice D1-D5 on a branch"), one commit on
`9654bb6e961a7b7cde77edd45bd4d0125efe33f5`.
Main before this work: `f674c2eff5aa6a44bf4c926d58c7ce771131b95b`.

## 1. What `parity-d1-d5` really contained

`git diff --name-status 9654bb6 parity-d1-d5` (17 files, +2717 / -192):

| Area | Branch content | Tests in branch |
| --- | --- | --- |
| D1 subagents v2 | `lib/subagent-config.mjs`, `lib/subagent-runner.mjs`, `lib/agents.mjs`, `lib/tools.mjs`, `bin/termux-code.mjs`: frontmatter `disallowedTools/maxTurns/skills/mcpServers/hooks/memory/effort/background`; `disallowedTools` enforcement; isolated worktrees/temp copies, parallel batch capped at 3 (default 2), summaries only; background task manager, `/tasks`; `task` tool accepts `tasks` batch and `background`. | `tests/subagent-v2.test.mjs` (9 tests) |
| D2 hooks v2 | `lib/hooks-events.mjs` (15 events, safe `if` expression evaluator, warn-once), `lib/hooks-http.mjs`, `lib/hooks.mjs` (handler types command/http/prompt, async, statusMessage, filters, all 15 events, Stop/UserPromptSubmit blocking), `bin/termux-code.mjs` (SessionStart/End, UserPromptSubmit, Pre/PostCompact, InstructionsLoaded, ConfigChange, Notification, StopFailure, PostToolUseFailure, SubagentStart/Stop; prompt hook loop; `stopHookMaxBlocks`). | `tests/hooks-events-v2.test.mjs` (10 tests, including the real turn Stop prompt-hook loop); `tests/hooks-v2.test.mjs` updated for 15 events |
| D3 memory v2 | `lib/auto-memory.mjs`, `lib/project-context.mjs`, `bin/termux-code.mjs`: per-project auto memory at `~/.termux-code/projects/<repo>/memory/MEMORY.md` (200 lines / 25 KB cap), on-demand topic files, rules `.termux-code/rules/*.md`, `CLAUDE.local.md`, bounded acyclic root-relative `@path` imports, on/off config + env; post-compaction reload of memory/instructions/skills; `/memory on|off|remember|topics|topic|status|show`. | `tests/memory-v2.test.mjs` (8 tests, including compaction survival/reload) |
| D5 plan file | `lib/plan-file.mjs` + `bin/termux-code.mjs`: `/plan <task>` writes `.termux-code/plans/<id>.md` with checklist, pins the checklist into todos/prompt and continues in auto-approve mode; no read-only gate and no y/N prompt; list/read/update helpers. | `tests/plan-file-v2.test.mjs` (5 tests) |

### Conflicts and what was superseded

- `lib/tools.mjs`: the branch tree predates later main work (`resolveHomeDir` platform paths and the updated real shell trust-boundary comment). Copying the branch file would have regressed those fixes. **Dropped the branch file; kept current main `lib/tools.mjs` and ported only the task-batch schema/handler hunks** (plus the new D4 `read_skill` tool).
- `bin/termux-code.mjs`: the branch file was based on old main and missed later P-B/P-C behavior (keyless pool rules, scripted checks, signal results, newer finish gates). **Dropped the stale tree; re-applied the D1/D2/D3/D5 hunks selectively onto current main.** One branch typo (`oneShotActive` in the task-manager `onDone` callback) was corrected to main's `oneShot`.
- `lib/hooks.mjs`: branch v2 is a superset of main hooks v2 (kept the timeout force-kill fix). Replaced main hooks with the v2 version; appended plugin hooks additively in D4. Existing tests that expected only the old 3 hook events were updated to the 15-event map.
- `lib/agents.mjs` and `lib/project-context.mjs`: no newer main edits conflicted; branch v2 changes applied directly.
- `package.json`: branch only appended its 4 v2 test files to the explicit `npm test` list. Kept main's list and appended all five new test files (`subagent-v2`, `hooks-events-v2`, `memory-v2`, `plan-file-v2`, `parity-d4`).
- **Nothing in the branch feature set was dropped as unsound.** All D1/D2/D3/D5 intent is on `main`, with tests.
- Branch state: local branch `parity-d1-d5` is left at `823492ed771be75e8274c08ca647634c707a0b06` (not merged, not pushed; its content has been re-applied on `main`). No stale merge was made.

### D1/D2/D3/D5 proof on main

- D1: `tests/subagent-v2.test.mjs` runs a batch concurrently in isolated worktrees and returns merged summaries; concurrency cap 3; background manager; `task` dispatch; plus `disallowedTools`/frontmatter tests.
- D2: `tests/hooks-events-v2.test.mjs` proves the turn Stop prompt hook sends the model back twice and then passes at `stopHookMaxBlocks`; `tests/parity-integration.test.mjs` and `tests/hooks-v2.test.mjs` keep the exit-2 Stop veto and two-veto cap behavior.
- D3: `tests/memory-v2.test.mjs` proves memory survives simulated compaction and is re-read by `onContextCompacted`; rules/`@imports` bounded/cyclic tests pass.
- D5: `tests/plan-file-v2.test.mjs` proves a plan file writes and pins a checklist with no approval text; `tests/parity-d4.test.mjs` exercises the real exported `/plan` handler (`planInput`) directly: `/plan Fix the parser...` writes `.termux-code/plans/<id>.md`, returns the checklist and `kind: 'plan'`, with no confirmation prompt or permission gate.

## 2. D4: skills, custom commands, output styles, plugins

### Skills (`.termux-code/skills/<name>/SKILL.md`, `~/.termux-code/skills/<name>/SKILL.md`, enabled plugins)

- Rewrote `lib/skills.mjs`: strict front matter `name` + `description`; project > user > plugin; missing/malformed `SKILL.md` is skipped with a clear warning (no crash). The system prompt gets only the short name/description index; bodies are never auto-inlined.
- Added the `read_skill` tool (README-style docs in `lib/tool-docs.mjs`, read-only in `lib/permission-modes.mjs`) and `lib/tools.mjs` handler calling `readSkillByName`; wired `read_skill` in `bin/termux-code.mjs`. `matchedSkillBodies`/`skillsUserNote` remain as no-op compatibility shims.
- Tests: `tests/parity-d4.test.mjs` (20 skills + global skill: index < 3000 chars, no body/path leak; `read_skill` loads the full file; missing/malformed warnings skipped no crash) and updated `tests/hooks-skills.test.mjs` (5 skills-tool tests).

### Custom slash commands (`.termux-code/commands/<name>.md`, `~/.termux-code/commands/<name>.md`)

- `lib/commands.mjs` is now shell-free: removed `execFile`/default shell runner; `!` lines (and `$ARGUMENTS` substituted into them) stay literal text and are never executed. Missing `@file` includes become visible markers; missing folders/empty load return empty lists; project > user > plugin precedence; built-in names (`plan`, `resume`, `rewind`, `status`, plus the rest of `HELP`) are rejected with reason `built-in`. Added `commandClashNote` and used it in the CLI for a clear clash note; plugin command shadowing is reported too.
- Tests: `tests/parity-d4.test.mjs` (expansion, shell-free `!` with no filesystem side effect, `@file`/missing file, all four built-ins rejected with clear note) and updated `tests/commands.test.mjs` (15 tests, replacing the old shell-execution expectations).

### Output styles (`concise`, `normal`, `detailed`)

- New `lib/output-styles.mjs`: style objects with distinct prompt text and summary length guidance/max chars; `styleNote`/`withStyle` marker block; `styleSummaryInstruction`/`styleSummaryMaxChars`; `loadOutputStyle`/`saveOutputStyle` store `outputStyle` in `.termux-code/settings.json` while preserving all other keys, with user-settings fallback and invalid-style rejection.
- Wired into `bin/termux-code.mjs`: style note appended to the project/system prompt and refreshed on `/style`; summary compactor prompt gets the style length instruction; `/style [concise|normal|detailed]` persists and reports; help updated.
- Tests: `tests/parity-d4.test.mjs` (default normal; concise persists, preserves quiet/permissions/hooks keys; reload; prompt text differs across all three; summary limits ordered; invalid style leaves setting unchanged).

### Plugins (local path only, per-project enable/disable)

- New `lib/plugins.mjs`: state in `.termux-code/plugins.json` (`{name, path, enabled}`); `installPlugin` registers a local folder's `plugin.json` (no fetch/npm/copy); `listPlugins` validates and warns/skips broken manifests; `setPluginEnabled`/`removePlugin`; allowlisted manifest keys only (`name`, `version`, `description`, `commands`, `skills`, `hooks`); settings/permissions/safety/env/model keys ignored with a warning; paths confined to the plugin folder; hooks are additive and never remove user/project hooks.
- Integrated into `lib/commands.mjs` (plugin commands `scope: plugin:<name>`, built-ins still rejected), `lib/skills.mjs` (plugin skills `plugin:<name>`), `lib/hooks.mjs` (plugin hooks appended with `scope: plugin:<name>`), and `bin/termux-code.mjs` (`/plugin [list|install <path>|enable|disable|remove]`, startup warnings). Plugins can never write `settings.json` or override a built-in command.
- Tests: `tests/parity-d4.test.mjs` (enable adds command/skill/hook, disable removes them, additive hooks alongside project hook, broken `plugin.json` warns and skips, safety keys ignored with warning and `settings.json` unchanged, `/help` and `/plan` plugin commands rejected as built-in) plus updated `tests/composio-phone.test.mjs` and `tests/tools.test.mjs` for the new `read_skill` tool.

## 3. Real examples

- Skill index line (only name + description):
  `- deploy: Run the deploy checklist before shipping`
- Expanded custom command (arguments replaced, `!` kept literal and not executed):
  command file body `Review $ARGUMENTS\n!touch should-not-run.txt` with args `src/app.mjs` expands to:
  `Review src/app.mjs`
  `!touch should-not-run.txt`
- Style line (applied to the system prompt):
  `## Output style: concise`
  Summary instruction: `Write the summary in at most 120 words / 800 characters.`
- Plugin enabling a command:
  `/plugin install ./plugins-src/demo` registers and enables the local folder; resulting load shows `ship` with `scope: plugin:demo` (`commands: ["ship:plugin:demo"]`), and disabling removes it. Manifest keys such as `settings`, `permissions`, `safety`, `permissionMode` are ignored with warnings and `settings.json` stays byte-for-byte unchanged.

## 4. Full suite result

`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`:

Result: **3354 tests, 3354 pass, 0 fail, 0 cancelled, 0 skipped, exit 0** (541 suites, 673 s). `benchmarks/pentest-report.md` metadata generated by the suite was reverted. All five new test files are in the explicit `npm test` list; `tests/composio-phone.test.mjs` and `tests/tools.test.mjs` exact tool-list/suggestion assertions were updated for the new `read_skill` tool.

## 5. Still unproven

No real-model or real-route run was possible: this machine has no network (`curl ... https://api.horde.ai/api/v2/status/models` returns stdout `000`, stderr `curl: (6) Could not resolve host: api.horde.ai`). Skills/`read_skill`, shell-free commands, styles, plugins, Stop prompt hooks and memory reload are proven by local tests and local mocks/HTTP only; a real model choosing a skill by name or a live prompt hook route was not exercised. Plugin installation is intentionally local-path only (no remote fetch/npm).
