# /split sessions, mid-task slash commands and team mode (2026-12-27)

Base: `main` `53714fa`. Keyless; no proxy tricks; refusal/censorship/provider safety logic untouched.

## What changed

- `lib/split.mjs` (new): split session records and logs (`.termux-code/splits/sessions/`, `logs/`), model picking with `--model` / `--route`, tmux window or detached-child backend with live log, `list` / `switch` / `close`, saved default (`~/.termux-code/split.json`, `/split default together|separate`), team brief + shared plan with step owners, shared note board, handoff notes, shared file log, one shared finish check, and process cleanup on close and on main exit.
- `bin/termux-code.mjs`:
  - Mid-task slash commands now execute at once against the running session: safe built-ins (`/status`, `/queue`, `/split`, `/stop`, `/help`, `/cwd`, `/todos`, `/context`, `/sessions`, `/model`, `/models`, `/model-info`, `/keys`, `/cost`, `/diff`, `/approve`, `/permissions`, `/report`, `/details`, `/rename`), custom commands from `loadCommands` and MCP prompts (tool-free side call), and `/queue ...`. Plain lines still queue and send in order after the task.
  - Unknown `/xyz` prints `Unknown command. /help for the list.` at once.
  - Blocked commands (`/clear`, `/resume`, `/fork`, `/update`, `/quit`, `/exit`, `/new`, `/session`, `/undo`, `/rewind`, `/compact`) print one plain line: `can't do that while a task runs, /stop first`. `/stop` interrupts.
  - `/split [prompt]`, `/split together [prompt]`, `/split --together`, `/split team`, `--model`, `--route`, `list`, `switch`, `close`, `default together|separate`, `note`.
  - Split children inherit `--scripted`, `--free-only`, `--all-models`, `--max-turns`, `--timeout`, `--provider-wait`, `--outage-wait`; main and child checkpoints are isolated (`isolateCheckpoint`); overlapping file writes print `[split] file overlap: session N wrote FILE...` and, in a team, land on the shared board; team watcher shows notes, shared file log and the finish report in both terminals (finish report once per process).
- `tests/split-sessions.test.mjs` (new): 11 tests (unit + PTY) covering all required behaviours.
- `package.json`: added `tests/split-sessions.test.mjs` to `testFiles`.

## Tests (real runs)

`node --test tests/split-sessions.test.mjs` -> 11 tests, 11 pass, 0 fail, 26.3 s.

- Mid-task slash runs at once; plain line queues and sends in order; unknown `/xyz` prints at once; blocked commands refuse with the plain line; custom command side call does not leak into the queued conversation.
- `/split` twice -> 3 sessions, 3 different models, own sessions/queues; `/split list` shows model, doing and state; slash does not leak; overlapping file write reported; `/split close` and main exit leave no child processes (PID check).
- `/split together`: two sessions on one plan, note from session 1 visible in session 2, handed-off step picked up, shared finish check passes once; saved together default makes plain `/split` start a team; tmux backend opens a real tmux window and closing removes it.

`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` -> 4757 tests, 4757 pass, 0 fail, 0 cancelled, 0 skipped, duration 410.9 s (EXIT 0).

## Live keyless check (two live models, together mode)

Fresh temp project and HOME, default tmux backend, `--free-only`, no proxy, no keys. Main: `horde/lmstudio/devstral-small-2-24b-instruct-2512`; split child: `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2`. Bounded for flaky free Horde queues with `--scripted --max-turns 3 --timeout 20 --outage-wait 8` (child inherits them). Final code at `17:32–17:33Z`.

Ran in a real PTY:

```
/split together --model lmstudio/devstral-small-2-24b-instruct-2512 session 1: write note.txt with the single line hello; session 2: write confirm.txt with the single line done
/split list
/split close 2
/exit
```

Result: elapsed 97 s, exit 0, all waits true (finish report at 94.4 s, close at 95.5 s).

- Team plan: `step-1` done by session 1, `step-2` done by session 2.
- Notes: session 1 `done: note.txt, confirm.txt` (step-1); session 2 `note: The file confirm.txt already contains the line "done"...` (step-2, it found session 1 already wrote the file and confirmed it).
- Shared file log: `note.txt` from session 1 (`17:32:21Z`), `confirm.txt` from session 1 (`17:32:42Z`); no overlap in this run (overlap is proven by the PTY test).
- Shared finish check: `ok: true`, `runs: 1`, at `17:33:45.076Z`, by session 2. Report: `Shared finish check passed once: session 1 (model devstral-small-2-24b-instruct-2512 (24B) · steps: write note.txt with the single line hello · files: note.txt, confirm.txt); session 2 (model Qwen3.5-35B-A3B-heretic-v2 (35B) · steps: write confirm.txt with the single line done).`
- Main saw session 2's note and finish report in its terminal; `/split list` showed both sessions idle with different models and the shared team; child log has its own note and the finish report; `note.txt` = `hello`, `confirm.txt` = `done`.
- After `/split close 2` and `/exit`: record `closed: true`, `state: closed`; tmux reports `no server running`.
