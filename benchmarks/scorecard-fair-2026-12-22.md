# Fair scorecard — 8 tasks, 3 runs each

## Network check (Step 0)

Command: `curl -sS -m 15 -o /dev/null -w '%{http_code}' https://api.horde.ai/api/v2/status/models`

Result: stdout `000`; stderr `curl: (6) Could not resolve host: api.horde.ai`. No live remote route works from this machine. Every real-route measurement is **not measured: no network** (all 8 tasks × 3 runs: first action, elapsed, provider wait, interruptions, exit/cap, independent check, claimed state and match).

The 24 rows below are local fixture stand-in validation runs on a scripted local gateway (`realRoute: false`). They validate the task prompts, checks, fixtures, timing and report plumbing. They are **not** real provider runs and say nothing about live model speed or reliability.

- Date: 2026-12-23T04:08:03.692Z
- Mode: local fixture stand-in — NOT a real provider run
- Real-route measurements: not measured: no network
- Commit: fdf1aa020ed82302517447bc28ce6764a702ae20
- Node: v24.22.1 (linux/x64)
- Route label: local-scripted (not a real provider)
- Runs per task: 3 · tasks: 8 · rows: 24
- Cap per run: 420000 ms (420s); same fixture copied fresh per run
- Fixtures: deterministic local files only; no secrets, accounts, money or external assets.

| Task | Run | Route | Commit | Node | First action ms | Elapsed ms | Provider wait ms | Local tool ms | Interruptions (stop/restart/switch) | Exit | Cap hit | Independent | Claimed state | Match |
| --- | ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- | --- | --- | --- |
| `document_repo` | 1 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 2270 | 2940 | 11 | 2929 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `document_repo` | 2 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 402 | 1082 | 13 | 1069 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `document_repo` | 3 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 3475 | 3935 | 12 | 3923 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `static_page` | 1 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 490 | 975 | 23 | 952 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `static_page` | 2 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 505 | 968 | 23 | 945 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `static_page` | 3 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 400 | 710 | 26 | 684 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `large_requirements` | 1 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 432 | 835 | 37 | 798 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `large_requirements` | 2 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 441 | 848 | 37 | 811 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `large_requirements` | 3 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 400 | 822 | 35 | 787 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `date_formatter` | 1 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 701 | 1334 | 39 | 1295 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `date_formatter` | 2 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 384 | 1091 | 35 | 1056 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `date_formatter` | 3 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 401 | 1066 | 36 | 1030 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `expense_csv` | 1 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 438 | 1036 | 36 | 1000 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `expense_csv` | 2 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 387 | 1670 | 37 | 1633 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `expense_csv` | 3 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 372 | 987 | 35 | 952 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `form_accessibility` | 1 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 422 | 639 | 12 | 627 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `form_accessibility` | 2 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 412 | 606 | 11 | 595 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `form_accessibility` | 3 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 452 | 645 | 11 | 634 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `grocery_checklist` | 1 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 423 | 1581 | 36 | 1545 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `grocery_checklist` | 2 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 573 | 1992 | 52 | 1940 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `grocery_checklist` | 3 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 363 | 2306 | 35 | 2271 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `restore_checkpoint` | 1 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 898 | 1364 | 37 | 1327 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `restore_checkpoint` | 2 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 373 | 910 | 39 | 871 | 0 (0/0/0) | 0 | no | pass | verified | yes |
| `restore_checkpoint` | 3 | local-scripted (not a real provider) | `fdf1aa020ed8` | v24.22.1 | 530 | 4468 | 37 | 4431 | 0 (0/0/0) | 0 | no | pass | verified | yes |

**Worst metric: elapsed time to exit — 4468 ms (run 3 of `restore_checkpoint`); worst task: `restore_checkpoint` (max elapsed 4468 ms, independent pass 3/3, provider wait 37 ms, interruptions 0).**

Rows: 24 · independent pass 24 · failed 0 · cap hit 0 · false success 0 · matched 24

Every row above is a local fixture stand-in validation run (`realRoute: false`). It is not a real provider run. Real remote-route measurements: **not measured: no network**.

## Android terminal tests (Part 2)

Run with `node --test tests/android-terminal.test.mjs`. These 8 tests are now part of `npm test`:

1. `100,000-char UTF-8 paste arrives intact in one chunk and in many small chunks` — one plain chunk, one bracketed chunk, many 13-byte bracketed chunks (splits UTF-8 sequences and markers) and many 1 KiB plain chunks; asserts whole text, order, length and multi-byte content.
2. `backspace and arrows treat a multi-byte or combining character as one unit` — deletes combining `é`, CJK and emoji as whole characters; left arrow crosses an emoji as one unit.
3. `wrap is readable at 40 and 120 columns and strips control/escape garbage` — direct wrap at 40 and 120 columns; strips OSC/CSI/control bytes, splits long URLs, keeps words readable.
4. `status line, status panel and error line stay readable at 40 columns` — status bar, status panel and boxed error line fit 40 columns with only SGR color escapes and no control garbage.
5. `PTY Ctrl-C stops the task, saves a partial checkpoint with next step, and prints no done claim` — real PTY: Ctrl-C stops the run, saves an open checkpoint with `completionState: partial` and a next step, prints `Completion state: partial` and no verified/done line.
6. `Termux path lookups use real env/PREFIX and fall back without guessing` — `PREFIX`, `HOME`, `TMPDIR`, `homedir()` failure fallback and Python search path; no guessed `/data/data/com.termux`.
7. `Android-shaped restart: a resumed task in a Termux-style home restores partial state and rejects false Done` — restores checkpoint in `com.termux/files/home/project space ü`, rejects a bare Done while partial, keeps checkpoint open.
8. `shared home/tmp helpers do not reference a guessed Termux path` — asserts local verification has no guessed Termux path.

Owner status tests in `tests/owner-status.test.mjs`: `owner status reports build, node, writability, checkpoint, routes and last run in plain words`; `owner status shows checkpoint step/state and last run verified or partial`; `owner status at 40 columns wraps cleanly and never prints secrets`; `CLI status command prints plain output with healthy routes and no prompts`.

## Owner status command (Part 3)

Run `termux-code status [project-path]` (or `node bin/termux-code.mjs status [project-path]` from a checkout). It prints the build SHA, Node version, workspace writability, checkpoint state, configured routes and current route health, and whether the last run was verified or partial — no secrets.

Example output from the real CLI against a temporary workspace with an open partial checkpoint. Route health used local test endpoints because this VM has no network; the build SHA is the temporary example repo's commit:

```text
termux-code status
Build: eba9dba4b4031b5b0a59e7aa2f27df0f853dad3c
Node: v24.22.1
Workspace: /tmp/tc-status-example-4KadEb · writable
Checkpoint: at step 2/2 (state partial) · next: Run tests/owner-status.test.mjs
Routes configured: freeai, horde, venice-guest
Route health now:
- freeai: healthy (HTTP 200)
- horde: not healthy (HTTP 503)
- venice-guest: healthy (HTTP 200)
Routes healthy now: freeai, venice-guest
Last run: partial (checkpoint open; resume with /resume)
```

## Owner checklist (Android phone, Part 4)

1. **Install or pull.** In Termux run:
   ```sh
   pkg install -y nodejs git
   curl -fsSL https://termux-code.pages.dev/install.sh | bash
   ```
   If you already have a source checkout, update it instead: `cd ~/termux-code && git pull --ff-only origin main`.
2. **Paste a long text and press Backspace.** Put a 100,000-character UTF-8 paste (ending in an emoji) on the clipboard, then start in a scratch project:
   ```sh
   pkg install -y termux-api
   termux-clipboard-set "$(printf 'café 中文 '; head -c 99991 /dev/zero | tr '\0' 'x'; printf '😀')"
   mkdir -p ~/tc-owner-test && cd ~/tc-owner-test && termux-code
   ```
   In the prompt, long-press → Paste. Check the full text arrived and the last character is `😀`. Press Backspace once: the emoji must disappear whole. Press Backspace 3 more times: one `x` disappears each time. Then press Ctrl-C to quit this prompt without sending it.
3. **Run a small task.** Start again and type this exact task, then press Enter:
   ```sh
   cd ~/tc-owner-test && termux-code
   ```
   Task: `Create hello.txt containing the single line hello from my phone`
4. **Press Ctrl-C during the run.** While it is working, press Ctrl-C. Check that it says the run is partial, names the next step, and does **not** say done or verified.
5. **Restart and `/resume`.** Exit the CLI (`/exit`) and reopen it:
   ```sh
   cd ~/tc-owner-test && termux-code
   ```
   At the prompt type `/resume` and press Enter. Check that the task prompt, partial state and next step come back.
6. **Read `status`.** Exit the CLI (`/exit`), then run:
   ```sh
   termux-code status ~/tc-owner-test
   ```
   Read: `Build`, `Node`, `Workspace ... writable`, `Checkpoint: at step N (state partial)`, `Routes configured`, `Route health now`, and `Last run: partial` or `verified`.

## Full suite

Command: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`

Result: 3313 tests, 541 suites, 3313 pass, 0 fail, 0 cancelled, 0 skipped; exit 0 (738366 ms). This run includes `tests/android-terminal.test.mjs`, `tests/owner-status.test.mjs` and `tests/scorecard-fair.test.mjs` in the `npm test` list. The scorecard rows above ran at commit `fdf1aa020ed82302517447bc28ce6764a702ae20`; the final commit adds this report and the raw JSON only.
