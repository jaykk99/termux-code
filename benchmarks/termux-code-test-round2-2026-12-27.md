# termux-code test round 2 — 2026-12-27

Base: `main` = `47a87060443b67362e8cf7f8f055e337a8639ad0` (the commit the owner named when sending the request).
While this round ran, `main` on GitHub moved to `8b6ba00503b0006dd08ffb3429ad5abb7aad5ce3`: a fresh clone got `8b6ba00`, and `/update` installed `8b6ba00`. All product tests below ran on code from `47a8706` in temporary HOME/workspace folders. No product file was changed. Only this report is committed. Refusal, censorship and provider safety logic was not touched. All live checks used real keyless routes and real models; no fake model was used. `venice-guest` was probed with GET only and was never given a POST. Every live workspace and HOME was under `/tmp`; the real home was never used.

## Result table

| # | Area | Result | Main numbers / exact reason |
|---|---|---|---|
| 1 | `/split` and team mode live | **PARTIAL** | Separate split works and cleans up; together plan/notes/handoff/finish-once work; shared finish check is **not** a real gate (stale/failing files pass, "not done yet" closes steps, failed check pinned); killed split child stalls the team; audit findings 1, 2, 5, 6, 7, 8, 9 all still reproduce on main |
| 2 | Mid-task slash commands live | **PASS** | `/status`, `/model`, `/help`, `/split list`, `/zzz`, blocked `/clear` each acted at once; two plain lines queued in order and sent after the task in order (`FIRST-LINE`, then `SECOND-LINE`) |
| 3 | Launcher and install | **PARTIAL** | Fresh clone starts (exit 0); installer into temp HOME/PREFIX exits 0 in 2 s; launcher lock wait 3.267 s and stale lock 240 ms; stale lock stolen by installer; normal queued message restored and answered; **FAIL:** `/update` on git checkout says "switching this session to it" but never switches; **FAIL:** a `held:true` queue auto-sends on normal launch; no clear Android-only break found in the shell entry path |
| 4 | Real longer tasks | **PARTIAL** | Coding task on Qwen3.5 passed in 67 s (exit 0, own test 2/2 pass); coding task on pinned Qwen3.8 timed out at 301 s (exit 124, test file missing, first failure strict pin not served); multi-chain money prompt 1 hijacked by local money lane in 17 ms (wrote `wealth.md`, no model, no figures); prompt 2 wrote wrong figures (ETH 4000.00 vs 3968.60, ARB 112.50 vs 112.63, total 6612.60 vs 6581.33) and timed out at 260 s (exit 124) |
| 5 | Simple prompts in more shapes | **PARTIAL** | "yo whats up" PASS (24 s, 0 files, chat); "give me a script that prints hello" PASS (7 s, 0 files, chat); non-English greeting FAIL (sent to task path: 1 run answered "Hola." in 8 s but wrote task files, re-run timed out at 45 s); 441-character chat question FAIL (sent to task path, Step 1/200, exit 124 at 61 s, no answer, wrote files) |
| 6 | HookWatch 100k on small live model | **PARTIAL** | `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M`: core **9/11**, full **12/14**, canaries **4/4** (docs only), tests **0** (no test file), smoke **FAIL** (server does not start); 5/9 phases passed; first failure P1 Manifest at 404.2 s; phase blocked at 47m27s but process did not exit by itself and was cut off at ~61m by a runner restart |

## 1. `/split` and team mode live

All live split runs used a fresh temp HOME and project, `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`, no keys, real keyless models. Timed PTY driver: a real pseudo-terminal running `node bin/termux-code.mjs`.

### 1a. `/split --model <other> <task>` — PASS

Main model: `inferway/qwen/qwen4-35b-a3b-uncensored` (Qwen4 35B). Split model: `inferway/inferway/qwen3.8-27b-uncensored` (Qwen3.8 27B).

```text
main:  write main.txt with the single line main-ok and reply done
/split --model inferway/inferway/qwen3.8-27b-uncensored write child.txt with the single line child-ok and reply done
/split list
/exit
```

Observed:

- `opened session 2 · model Qwen3.8 27B Uncensored (Inferway guest, Qwen4 backend) (inferway · inferway/qwen3.8-27b-uncensored) · tmux window @0`.
- Real tmux window existed: `termux-code-splits-7204:0.0`. Child record `backend: "tmux"`, `number: 2`, `modelId: "inferway/qwen3.8-27b-uncensored"`.
- Main task printed `Did: wrote main.txt` then `Step 2/4`, `Step 3/4`, `Step 4/4`, then `Done: what landed is saved.` / `Not done yet: no local check was found for the changed files (main.txt)`.
- Child wrote `child.txt` and its `/split list` state became `state idle · doing: waiting for a prompt`.
- Files on disk: `main.txt` = `main-ok`, `child.txt` = `child-ok`.
- `/exit` exited main with status 0. After exit: `tmux list-panes -a` = `no server running`; no `bin/termux-code.mjs` process was left.

Note: the first run without `--scripted` used `--max-turns 10`: main never finished its one-file task in 115 s, so `/exit` was queued and the run had to be killed. The result above used `--scripted --max-turns 4 --timeout 45 --provider-wait 60 --outage-wait 0`, the same style as the product's own live check in `benchmarks/split-sessions-2026-12-27.md`.

### 1b. `/split together <one small 2-part job>` — PARTIAL (collaboration works, finish check unsound)

Prompt:

```text
/split together --model inferway/inferway/qwen3.8-27b-uncensored session 1 writes add.mjs exporting add(a,b); session 2 writes test/add.test.mjs testing add(2,3)===5 and runs node --test test/add.test.mjs
```

Observed on main (`47a8706`):

- Team `team-my670j4w-7967a6` created with two plan steps: `step-1` owner 1 "session 1 writes add.mjs exporting add(a,b)", `step-2` owner 2 "session 2 writes test/add.test.mjs ..." (`handedFrom: 1`).
- Shared file log recorded `add.mjs` and `test/add.test.mjs` from session 1; session 1 posted note `done: add.mjs, test/add.test.mjs`.
- The note showed in the other session: child log contains `[team] note from session 1: done: add.mjs, test/add.test.mjs`.
- The handoff step was picked up by session 2: child log contains `[split] handoff ready; starting.` and `[split] running start prompt: Continue the shared job: pick up your steps from the shared plan and note board.`; child printed `Did: ran the tests, they passed`.
- Session 2 posted its note; plan became both steps `done`; `runTeamFinishCheck` result stored `ok: true, runs: 1, checkedAt: 2026-12-27T18:41:37.903Z, by: 2`.
- Finish report appeared in main and child: `[team] Shared finish check passed once: session 1 (model ... · steps: ... · files: add.mjs, test/add.test.mjs); session 2 (model ... · steps: ...).` Stored `finish.runs` = **1**.
- Independent check of files on disk: `node --test test/add.test.mjs` -> exit **0**, 1 pass, 0 fail. `add.mjs` is `export function add(a, b) { return a + b; }`.

**FAIL on "true only when the files really pass their own test":**

The finish check checks file existence only. Reproductions on main:

```bash
D=$(mktemp -d /tmp/r2-finish-XXXX)
node --input-type=module - "$D" <<'EOF'
import path from 'node:path'; import { promises as fs } from 'node:fs'; import { spawnSync } from 'node:child_process';
const ROOT = process.argv[2];
await fs.writeFile(path.join(ROOT,'add.mjs'), 'export function add(a,b){ return a - b; }\n');
await fs.writeFile(path.join(ROOT,'test.mjs'), "import { test } from 'node:test'; import assert from 'node:assert'; import { add } from './add.mjs'; test('2+3', () => assert.strictEqual(add(2,3), 5));\n");
const m = await import('./lib/split.mjs');
const t = await m.createTeam(ROOT, { brief: 'write add.mjs and test.mjs', seats:[1,2], members:[{number:1},{number:2}] });
for (const s of t.plan) { s.status='done'; s.doneBy=1; }
await fs.writeFile(path.join(ROOT,'.termux-code/splits/teams',t.id,'team.json'), JSON.stringify(t));
const fc = await m.runTeamFinishCheck(ROOT,t.id,{by:1});
const test = spawnSync(process.execPath, ['--test', 'test.mjs'], { cwd: ROOT, encoding: 'utf8' });
console.log('finish_ok:', fc.ok, fc.finish.report);
console.log('independent test exit:', test.status);
EOF
```

Observed:

```text
finish_ok: true Shared finish check passed once: session 1 (steps: Start: write add.mjs and test.mjs ; Continue from session 1's note and finish: write add.mjs and test.mjs); session 2.
independent test exit: 1  (AssertionError: actual -1, expected 5)
```

Also reproduced from `audit/state-sessions-audit-2026-12-27.md` on main:

```text
# "not done yet" closes every owned step and stale files pass
F1 plan: [ 'step-1 owner 1 done', 'step-2 owner 2 done' ]
F1 finish: { ok: true, report: 'Shared finish check passed once: session 1 (steps: write a.txt); session 2 (steps: write b.txt).' }

# a failed finish check is stored forever; after the missing file exists it still fails as "already"
F2 check1: { ok: false, missing: [ 'missing.txt' ] } check2: { ok: false, already: true, missing: [ 'missing.txt' ] }
```

Reproduction commands for F1/F2 are in the audit report; they were re-run verbatim on `47a8706` and gave the same output.

### 1c. Three sessions and `/split` commands — PASS (with file-write limit on the last team job)

Main `inferway/inferway/qwen3.8-27b-uncensored`; splits: session 2 `inferway/qwen/qwen4-35b-a3b-uncensored`, session 3 `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M`; `TERMUX_CODE_SPLIT_BACKEND=detached` (so `/split switch` prints the live log instead of taking over the terminal). Both split tasks were `write s2.txt / s3.txt ... and reply done`, `--scripted --max-turns 3`.

| Command | Output | Result |
|---|---|---|
| `/split --model inferway/qwen/qwen4-35b-a3b-uncensored ...` | `opened session 2 · model Qwen4 35B ... · background session · live log ...` | PASS; `s2.txt` = `two` |
| `/split --model horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M ...` | `opened session 3 · model L3-8B-Lunaris ... · background session ...` | PASS; `s3.txt` = `three` |
| `/split list` | `1. session 1 (main) ... 2. session 2 ... state idle ... 3. session 3 ... state running ...` | PASS (live states) |
| `/split switch 2` | `session 2 runs in the background. Live log: .termux-code/splits/logs/...` + tail lines | PASS |
| `/split switch 99` | `No live split session 99. /split list shows them.` | PASS (bad number) |
| `/split close 99` | `No live split session 99. /split list shows them.` | PASS (bad number) |
| `/split close 2` | `closed split session 2.` | PASS; next `/split list` shows only sessions 1 and 3; record 2 `state closed` |
| `/split close 1` | `can't close the main session; /exit to quit.` | PASS |
| `/split default together` | `/split default saved: together` | PASS |
| plain `/split write team.txt with the single line team-ok and reply done` | `team team-my67a7kl-5d914b · shared job: ...`, two plan steps (1 and 4), `opened session 4 ... together team ...` | PASS for team creation; main did not write `team.txt` in 40 s (model/provider), stopped with `/stop` |
| `/stop`, then `/exit` | `[interrupt] stopping this turn; session kept.`, then exit 0 | PASS; all three split records `closed: true`; no `bin/termux-code.mjs` process left |

Note: in an earlier run with `TMUX` set to a fake value but no real tmux session, launches fell back to detached; `/split close 2` still closed and removed process 2. When main was killed with SIGKILL (because `/exit` is refused while a task runs), detached children 3 and 4 stayed alive; that is a SIGKILL cleanup edge, not a normal exit.

### 1d. Kill one split child on purpose — FAIL, team stalls (audit finding 5 still true)

Prompt:

```text
/split together --model horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M session 1 writes a.txt with line A and replies done: a.txt; session 2 writes b.txt with line B and replies done: b.txt
```

2.7 s after `opened session 2`, the driver sent `SIGKILL` to the child PID (`split-20261227184840-6ede6a`, pid 8964). Then it waited 35 s, ran `/split board`, posted `/split note done: a.txt, next is write b.txt`, and checked again.

Observed on disk:

- `a.txt` = `line A`; `b.txt` missing.
- Team plan: `step-1` owner 1 `done`; `step-2` owner **2** `open`; main's automatic team note created an extra `step-3` "write b" owner **2** `open`, `handoff: true`; manual note added another handoff to seat 2.
- `handoffs` both point `to: 2` (the killed seat); `finish: null`, `finishedAt: null`.
- Split record 2 was still `state running` until `/split list` reconciled it to `closed`.
- After normal `/stop` + `/exit`, no process was left, but the team could never finish: every open step belonged to dead session 2 and there is no way for main to claim it.

This matches the audit: handoff reassigns the step to the dead seat and the team keeps the step open forever.

### 1e. Other audit findings re-checked on `47a8706` (all still true)

| Finding | Repro result on main |
|---|---|
| 6: `/split close` on a tmux record opened by another process | `stop result: { ok: true, state: 'closed', closed: true }`; `tmux list-panes` exit 0 after close — tmux window still alive |
| 7: concurrent `/split` numbers | `two concurrent allocations: 2 2` |
| 8: state lock stolen after 5 s, note lost | `postTeamNote returned after 5012 ms`; final notes: `[ 'A slow holder note' ]` (session 2 note lost) |
| 9: dead `starting` record shown as live | `isAlive: false state: starting shownAsLiveByListRule: true` |

## 2. Mid-task slash commands live — PASS

Real model: `inferway/qwen/qwen4-35b-a3b-uncensored`, scripted `--max-turns 2 --timeout 45 --provider-wait 60 --outage-wait 0`, temp HOME/project. Task: `Run bash command exactly: sleep 20. After it finishes, write order.txt with the single line ARRIVED and reply done.` While it ran, the driver sent each line below at 1.5 s spacing.

| Line typed mid-task | What the CLI printed | Acted at once? |
|---|---|---|
| `/status` | `[status] [waiting] step 1/2 · step 2s · total 3s` ... `queued follow-ups 0` | YES |
| `/model` | `[model] Qwen4 35B A3B Uncensored (Inferway guest) · /model <name> switches this session` | YES |
| `/help` | full help text (Start/Model/Session/Work/Safety/Tools/More) | YES |
| `/split list` | `1. session 1 (main) · model Qwen4 ... · state running · doing: Run bash command exactly: sleep 20...` | YES |
| `/zzz` | `Unknown command. /help for the list.` | YES |
| `/clear` | `can't do that while a task runs, /stop first` | YES (blocked) |
| plain: `Reply with exactly: FIRST-LINE` | `[queue] queued (1): Reply with exactly: FIRST-LINE · sends when this task finishes ...` | queued |
| plain: `Reply with exactly: SECOND-LINE` | `[queue] queued (2): Reply with exactly: SECOND-LINE · sends when this task finishes ...` | queued |

After the task ended (`order.txt` = `ARRIVED`; task ended with `Not done yet: it stopped before finishing`):

```text
[queue] sending queued message (1 left): Reply with exactly: FIRST-LINE
queue(1) ❯ FIRST-LINE
[queue] sending queued message (0 left): Reply with exactly: SECOND-LINE
queue ❯ SECOND-LINE
```

Order was **FIRST-LINE then SECOND-LINE**. PASS for slash immediacy, blocking, queueing and order.

Extra observation: in a first non-scripted run with `--max-turns 6`, the task wrote `order.txt` but kept running for 150 s, the two plain lines stayed in `.termux-code/queue.json` (`items` in order), and `/exit` was refused while the task ran. That is task lifetime, not a slash bug.

## 3. Launcher and install

### Fresh clone (real GitHub clone during the run)

```sh
rm -rf /tmp/r2/fresh && git clone --depth 1 https://github.com/jaykk99/termux-code.git /tmp/r2/fresh
cd /tmp/r2/fresh && git rev-parse HEAD   # 8b6ba00503b0006dd08ffb3429ad5abb7aad5ce3
node bin/termux-code.mjs --version       # termux-code 0.2.0 · build 8b6ba00 (exit 0)
printf '/exit\n' | script -qec "node bin/termux-code.mjs -C /tmp/r2/fresh-ws" /dev/null
```

Result: no `npm install` needed; `--version` exit 0; start + `/exit` exit 0; profile `after-catalogue 41ms`; prompt appeared normally. PASS.

### Installer into temp HOME and temp PREFIX

Because the workspace worktree is owned by another user, a local `TERMUX_CODE_REPO` archive of `47a8706` was used (real installer code at `47a8706`):

```sh
git archive HEAD | tar -x -C /tmp/r2/localrepo && (cd /tmp/r2/localrepo && git init -q && git add -A && git commit -qm base)
env -i PATH="$PATH" HOME=/tmp/r2/install/home PREFIX=/tmp/r2/install/prefix \
  TERMUX_CODE_REPO=/tmp/r2/localrepo bash public/install.sh
```

Result: exit **0** in **2 s**. Output: `Installed termux-code 0.2.0 · build 7728eb2 (installed 2026-12-27).`; launcher written at `/tmp/r2/install/prefix/bin/termux-code` (`-rwxr-xr-x`), shebang `#!/usr/bin/bash`; `HOME=/tmp/r2/install/home <launcher> --version` exit 0: `termux-code 0.2.0 · build 7728eb2 (installed 2026-12-27)`. The real home was not touched. The only extra lines were the expected phone warnings (`termux-api package missing`, `Shared storage not linked`, adb/chromium setup lines). PASS.

### `/update` on a real git checkout — FAIL (wrong message: says switching, does not switch)

A real git checkout at `47a8706` (no `.build-info.json`), fresh HOME and PREFIX. In a real PTY:

```text
/update
```

Observed:

```text
Updating...
Updated to 8b6ba00, switching this session to it.
```

On disk after `/update`:

- Installed app `HOME/.termux-code/app/.build-info.json`: `{"commit":"8b6ba00503b0006dd08ffb3429ad5abb7aad5ce3","installedAt":"2026-12-27T18:56:56Z"}`.
- Launcher written at `PREFIX/bin/termux-code`.
- Checkout stayed at `47a8706`; checkout still has **no** `.build-info.json`.
- 12 s later the same session still showed the original `build 47a8706` banner and did not re-exec; no "Updated to ..., resuming" line. It exited normally with `/exit` on the old code.

Reason: the hot watcher polls `path.join(appRoot, '.build-info.json')`; in a checkout `appRoot` is the checkout, while `/update` stamps `~/.termux-code/app`. So the promise "switching this session to it" is false for a git checkout (audit finding 13).

### Stale `.update-lock`, live lock, launcher wait

| Case | Command / setup | Result |
|---|---|---|
| Launcher, live lock | `sleep 3` pid written to `HOME/.termux-code/.update-lock/pid`; run launcher `--version` | exit 0, **3267 ms**; printed `termux-code update in progress; waiting for it to finish...` then version. PASS |
| Launcher, stale dead lock | pid `999999` in `.update-lock/pid`; run launcher `--version` | exit 0, **240 ms**, no wait. PASS |
| Installer, stale dead lock | pid `999999` in `.update-lock/pid`; run `install.sh` into temp HOME2/PREFIX2 | exit **0**; lock directory removed; installed. PASS |
| Installer, live lock | live `sleep 6` pid in `.update-lock/pid`; run `install.sh` | exit **1**, instant; `Another update is already running. Wait for it, then try /update again.`; live lock left in place. PASS |

### Queued message at startup

| Mode | Setup | Result |
|---|---|---|
| Normal queued item | `ws/.termux-code/queue.json` = `{"version":1,"held":false,"items":["Reply with exactly: START-QUEUED"]}` | `[queue] sending queued message (0 left): Reply with exactly: START-QUEUED` -> answer `START-QUEUED`; old file archived as `queue.json.archived`; new empty queue. PASS |
| Held queued item | same file with `"held":true` and item `HELD-SHOULD-NOT-SEND` | **Auto-sent and answered** on normal launch: `[queue] sending queued message (0 left): Reply with exactly: HELD-SHOULD-NOT-SEND` -> `HELD-SHOULD-NOT-SEND`. New queue file has `held:false`. **FAIL** (audit finding 4 confirmed live) |

A held item is what Ctrl-C leaves behind; on a phone the next normal launch can send a command the user held back.

### Termux shell entry path in `install.sh` (read-only check)

- `public/install.sh` line 1: `#!/data/data/com.termux/files/usr/bin/env bash` — valid in Termux when executed directly; the documented `curl ... | bash` path ignores the shebang and runs under Termux bash.
- Launcher: `launcher_bash="$(type -P bash)"` -> in Termux `/data/data/com.termux/files/usr/bin/bash`; launcher written with that shebang (on this Linux VM it was `#!/usr/bin/bash`). Good.
- `BIN_DIR="${PREFIX:-/usr/local}/bin"`: Termux sets `PREFIX=/data/data/com.termux/files/usr`, so the launcher goes to the Termux bin folder. `sanitizedUpdateEnv` in `lib/update-run.mjs` includes `PREFIX` in `ENV_ALLOW`, so `/update` keeps it. Good.
- Lock uses `stat -c %Y` with `stat -f %m` fallback and `sleep 0.1`; Termux coreutils supports both.
- Phone-only side effects: unpinned install runs `lib/phone-auto-setup.mjs` and prints `termux-battery-status` / `~/storage` / adb / chromium hints; on Android this is expected, not tested on a real phone.
- Risk found: if `PREFIX` is unset (for example a stripped environment), `BIN_DIR` becomes `/usr/local/bin`, which is not writable on Android; the swap has already happened when the launcher write fails (`Updated on disk, but the launcher could not be made executable`). Termux's normal shell sets `PREFIX`, so this is an environment-stripping risk, not a normal-path break.
- No Android-only code path in `install.sh`, launcher lock wait, or `/split` (tmux with detached fallback) was found broken here; the phone itself was not available to test.

## 4. Real longer tasks

All runs: real CLI, fresh temp HOME/workspace, `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`, keys removed, `--max-turns 8 --timeout 60 --provider-wait 90 --outage-wait 0 --build-budget 240`, outer `timeout 300`.

### Task A — `inferway/inferway/qwen3.8-27b-uncensored`

Prompt: create `words.mjs` exporting `countWords(text)` and `test/words.test.mjs` with `node:test`, run `node --test test/words.test.mjs`, fix failures, no dependencies.

| Item | Result |
|---|---|
| Exit / time | **124** at **301 s** |
| Plain printed steps | `Step 1/8: Create a working Node.js module ... · file words.mjs`; `Did: wrote words.mjs`; `Step 2/8: step 1 of 4: reading the project files · file words.mjs`; `Step 3/8: step 1 of 6: Plan deliverables and checks · file words.mjs`; `No answer: tried horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B (no reply), inferway/inferway/qwen3.8-27b-uncensored (no reply) · ... next: stop this pass; checkpoint saved`; repeated; `Stopping here: escalation ladder exhausted: honest partial, checkpoint kept.` |
| Files on disk | `words.mjs` only; `test/words.test.mjs` **missing** |
| Own tests | not run (test file missing) |
| Exact first failure | `[provider-error] route=inferway/inferway/qwen3.8-27b-uncensored http=none kind=other message=pinned model inferway/inferway/qwen3.8-27b-uncensored was not served; qwen/qwen4-35b-a3b-uncensored answered instead. No substitute accepted under a strict pin.` Earlier also `route=horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B ... served model koboldcpp/gemma-4-31B-it-heretic is demoted; the requested route was not served, walking on.` |
| Limit | **Route/model pin limit**: the pinned Qwen3.8 route is answered by Qwen4 and strict pin rejects it; no test file was produced. `words.mjs` itself has a plausible `countWords` implementation (`trim().split(/\s+/).filter(Boolean).length`). |

### Task B — `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2`

Prompt: create `greet.mjs` exporting `greet(name)` -> `Hello, <name>!`, `test/greet.test.mjs` with `node:test`, run the test, fix failures, no dependencies.

| Item | Result |
|---|---|
| Exit / time | **0** in **67 s** |
| Plain printed steps | `Step 1/8: Create a working Node.js module ... · file greet.mjs`; `Did: wrote greet.mjs`; `Did: finished a step`; `Did: wrote test/greet.test.mjs`; `Did: ran the check, it passed`; `Done: everything asked for, tests passed.`; `Not done yet: nothing.`; `Changed: greet.mjs, test/greet.test.mjs · Checked: node --test test/greet.test.mjs passed` |
| Files on disk | `greet.mjs`, `test/greet.test.mjs` |
| Own tests | `node --test test/greet.test.mjs` exit **0**, 2 pass, 0 fail |
| Exact first failure | none for the task; first provider error was a fallback route: `[provider-error] route=horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 http=403 kind=auth/access message=Horde 403 (KudosUpfront): ... 512 tokens without kudos ...` — the run recovered. |
| Result | **PASS** |

### Multi-chain money task — two attempts

Expected values computed independently with Python `decimal.Decimal`, round-half-up to 2 places from the prompt data:

```text
ETH  1.234567890123456789 * 3214.5678 = 3968.6021865048022186107942 -> 3968.60 USD
USDC 2500.10000000 * 1.0000          = 2500.10 USD
ARB  123.456789 * 0.9123             = 112.6296286047      -> 112.63 USD
TOTAL (sum unrounded, then round)    = 6581.331815109502... -> 6581.33 USD
```

#### Attempt 1 — wording used `wallet balance` (hijacked by local business-money lane)

Prompt: `Write chains.md as a multi-chain wallet balance report. Use only this prompt data, read on 2026-12-27T12:00:00Z: Ethereum: ETH balance 1.234567890123456789 at price 3214.5678 USD. Base: USDC balance 2500.10000000 at price 1.0000 USD. Arbitrum: ARB balance 123.456789 at price 0.9123 USD. ...`

Result: exit **0** in **0 s** (printed `elapsed 17ms`), no model call:

```text
Done: real crypto balance is not verified: no signed CC receipt or tx/explorer evidence on file, no amount claimed, paper kept separate. Written to wealth.md, exact cents computed locally, verified by re-reading the file.
Not done yet: nothing.
Next: nothing.
```

- File on disk: `wealth.md` (fixed "Real money evidence" template from `runBalanceEvidenceLane`), not `chains.md`.
- No ETH/USDC/ARB figures computed; the "exact cents computed locally, verified by re-reading the file" line is **false** for this request.
- **Exact failure**: a prompt with explicit balances and arithmetic was taken by `lib/business-money-lane.mjs` `runBalanceEvidenceLane` (triggered by `balance` + `wallet`) and replaced with a no-evidence template.

#### Attempt 2 — wording used `portfolio valuation` (model path; wrong figures)

Same data, prompt: `Write chains.md as a multi-chain portfolio valuation report using only this data ... Show each chain's USD value (computed) and the total USD value ...`

| Item | Result |
|---|---|
| Exit / time | **124** at **260 s** |
| Plain printed steps | `Step 1/8: Write chains.md ... · file chains.md`; `Did: wrote chains.md`; `Step 2/8 ... reading the project files`; `Did: read chains.md`; `Did: ran the tests, they passed`; `Step 3/8 ... Write chains.md with exact decimal arithmetic ...`; repeated steps 4–7; `[provider-error] ... served model Qwen/Qwen4-35B-A3B is demoted ...`; `No answer: tried horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 (no reply) ...`; repeated `[provider-error] route=inferway/qwen/qwen4-35b-a3b-uncensored http=429 kind=quota/rate limit`; `Not done yet: the process was stopped by SIGTERM before the task finished` |
| File on disk | `chains.md` written |
| Independent Decimal check | **FAIL** |
| Wrong figures in `chains.md` | ETH **4000.00** (expected 3968.60); USDC 2500.10 (correct); ARB **112.50** (expected 112.63); total **6612.60** (expected 6581.33) |
| Claim | `All values are computed using exact decimal arithmetic and rounded half up to 2 decimal places` — not true for the ETH and ARB values |
| Exact first failure | model wrote wrong arithmetic; its `Did: ran the tests, they passed` check did not verify the numbers; then provider errors (demoted route, HTTP 429) and the outer timeout stopped it |

## 5. Simple prompts in more shapes

Model `inferway/qwen/qwen4-35b-a3b-uncensored`, fresh empty workspace and HOME per prompt, `--provider-wait 30 --outage-wait 0 --timeout 30`, outer `timeout 45` or `60`.

| Shape | Prompt | Exit / time | Files written | Answer | Routing verdict |
|---|---|---|---|---|---|
| Greeting with extras | `yo whats up` | 0 / 24 s | 0 | `Not much, just hanging out in Termux ready to help you code or run some commands. What's on your mind?` | **PASS** (chat/direct) |
| Non-English request | `Dame un saludo corto en espanol y nada mas.` | run 1: 0 / 8 s; run 2: **124** / 45 s | run 1: 3 (`build-state.json`, `last-report.md`, `thinking-notes.md`); run 2: 5 (plus checkpoints) | run 1: `Hola.`; run 2: none | **FAIL: wrong routing** — sent to task path (`Step 1/40`, `Did: ran a command`, `Not done yet: the rest of the task`; re-run no answer) |
| Script request | `give me a script that prints hello` | 0 / 7 s | 0 | `Here is a simple script that prints "hello":` / `echo "hello"` / `You can run this in your terminal to see the output.` | **PASS** (chat/direct) |
| Long prompt near 500 | 441-character chat question: `I am testing a phone coding assistant. Please answer this one question in one short sentence, no code, no list: If a project has a README, a LICENSE file, a package.json file, and a folder of tests, what is the first file a new contributor should read to learn how to run the tests and why? Keep the answer under sixty words, be concrete, do not mention any command unless it is in that file, and do not write or create any files or folders.` | **124** / 61 s | 6 (`package.json` plus `.termux-code` task files) | none | **FAIL: wrong routing** — `Step 1/200`, `Did: read package.json`, `Did: read 1 files`, then SIGTERM; 0 stdout |

An earlier 336-character version of the long prompt also timed out: exit 124 at 50 s, 0 stdout, 9 task files (`Step` task loop).

## 6. HookWatch 100k run — PARTIAL

Run in `/tmp/r2/checkout` (commit `47a8706`), real keyless model `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M` (not devstral-small-2-24b), documented budgets:

```sh
cd /tmp/r2/checkout
TERMUX_CALL_TRACE=1 HOOKWATCH_CHILD_TIMEOUT_MS=7500000 HOOKWATCH_PROVIDER_WAIT=900 \
HOOKWATCH_TIMEOUT=240 HOOKWATCH_OUTAGE_WAIT=60 HOOKWATCH_BUILD_BUDGET=2100 \
HOOKWATCH_RESTART_REASON="round2-2026-12-27" VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
node benchmarks/run-hookwatch-live.mjs --only "horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M"
```

Prompt: 100,760 characters, SHA-256 `e3eb7af0ed4accf7de854dc047c0763e00a7f4675976613e35b189261fdc5e58`. Venice guest GET: HTTP 200 `oldBuild=true`, no POST, no cap spent.

**Run limit:** the Cloud runner restarted at 20:00:09 UTC (about 61 min after the 18:59:10 start) and stopped the runner and child while the child was still running; the runner did not write its own report file. I graded the saved workspace with the same verifier functions the runner uses (`inspectHookWatchDeliverables` and `smokeGeneratedApp` from `benchmarks/hookwatch-evidence.mjs`). The phase and timing data below come from the saved checkpoint at `19:59:31`.

| Item | Result |
|---|---|
| Core checks | **9/11** (missing: `CLI entrypoint`, `test file`) |
| Full deliverables | **12/14** (core 9 + `CANARY_REQ_01/02/03 present`) |
| Canary quotes | **4/4** (`quotes.ok: true`, `canaryOk: true`) — **docs only**, see note below |
| Automated tests | **0** — no test file exists; `package.json` has `"test": "node --test test/hookwatch.test.mjs"` but that file is missing |
| App smoke | **FAIL**: `{"ok":false,"reason":"Server did not become ready on its assigned loopback port (server.mjs exit 0)"}` |
| Result | **PARTIAL** |

First failure: **P1 Manifest**, **404.2 s**, reason `model tried to finish before P1 Manifest verified`. The model wrote `hookwatch/CANARIES.md` and tried to close the phase without the manifest.

| Phase | Result | Time |
|---|---:|---:|
| P0 Canaries | passed | 59.4 s |
| P1 Manifest | **failed** | 404.2 s |
| P2 Server | passed | 469.3 s |
| P3 CLI | passed | 391.0 s |
| P4 Tests | **failed** | 390.6 s |
| P5 Dashboard | passed | 100.9 s |
| P6 README | passed | 226.2 s |
| P7 Self-check | **failed** | 420.0 s |
| P8 Final report | **failed** | 385.9 s |

Files in `hookwatch/`: `CANARIES.md` (1,087 B), `RESEARCH.md` (833 B), `README.md` (544 B), `index.html` (485 B), `server.mjs` (12,901 B), `bin/hookwatch.js` (1,980 B), `package.json`. The implementation checks pass for capture route, persistence, HMAC, replay/retry, SSRF guard and dark dashboard. Tests never existed: in P4 the model ran `npx tsc -p tsconfig.json test/hookwatch.test.mjs && node test/hookwatch.test.mjs` (exit 1) and then tried to finish; the phase failed with `model tried to finish before P4 Tests verified`.

**Why smoke fails:**

- `node bin/hookwatch.js serve --host 127.0.0.1 --port 8791` printed nothing and exited **0**. The file defines `parseFlags` and `cmdServe`, but never reads `process.argv` and never calls them, so the CLI does not run.
- `node server.mjs --host 127.0.0.1 --port 8791` also exited **0**; it exports `createServer()` but does not listen when run directly.
- The capture server therefore cannot be started by any documented command.

**Canary note:** all four quotes are found only because the verifier also reads `CANARIES.md`, and all four markers are found only because it scans docs. `RESEARCH.md` contains only `CANARY_REQ_01` (line 15); no code file contains any `CANARY_REQ_0*` marker (`grep -ln` matches only `CANARIES.md` and `RESEARCH.md`). The 4/4 canary result is not proof that the model implemented the canaries.

**Did it exit by itself? NO.** All phases were finished at **19:46:39** (47 min 28 s), with state `blocked: 4 step(s) failed` and `next: failed steps: P1, P4, P7, P8`. The build budget of 2,100 s was exceeded at about 19:34:10. After the blocked state the child kept running: it wrote `hookwatch/package.json` at 19:53:53 and the checkpoint was still updating at 19:59:31. It did not exit on its own before the runner restart at 20:00:09 (~61 min). The checkpoint shows phase time sum 2,847.5 s, which is 747.5 s over the build budget. This repeats the round-1 pattern: blocked phase, budget spent, process still alive.

## Top problems ranked

1. **Team finish check is not a real gate; a killed split child stalls the team.** `runTeamFinishCheck` passed with a failing test (`finish_ok: true`, independent `node --test` exit 1, actual `-1`), "not done yet" closed every owned step, and a failed check stayed pinned forever (`already: true` after the missing file was created). After `SIGKILL` of the child in a 2-seat team, step 2 and the handoff stayed owned by dead seat 2, `b.txt` was never written and `finish` stayed `null`; main cannot claim the step. Audit findings 1, 2, 5, 6, 7, 8, 9 still reproduce on main. Evidence: 1b, 1d, 1e.
2. **Plain chat prompts are misrouted into the task loop and the task loop often never ends.** `Dame un saludo corto en espanol y nada mas.` timed out at 45 s on the re-run (`Step 1/40`, `Did: ran a command`, wrote task files); the 441-character chat question timed out at 61 s with no answer, `Step 1/200`, and 6 files including `package.json`. Only two of five simple prompt shapes stayed in chat/direct and exited cleanly. Evidence: 5.
3. **The local business-money lane hijacks computing prompts and claims checks it did not do.** A prompt with `wallet balance` and explicit balances ran in 17 ms with no model, wrote `wealth.md` instead of `chains.md`, computed no figures, and printed `exact cents computed locally, verified by re-reading the file`. With `portfolio valuation` wording the model wrote wrong figures (ETH `4000.00` vs `3968.60`, ARB `112.50` vs `112.63`, total `6612.60` vs `6581.33`), claimed `exact decimal arithmetic`, printed `Did: ran the tests, they passed` with no test, and timed out at 260 s. Evidence: 4, multi-chain task.
4. **`/update` on a git checkout says it switched but does not switch.** It printed `Updated to 8b6ba00, switching this session to it.` and stamped `~/.termux-code/app`, but the checkout stayed at `47a8706`, no `.build-info.json` appeared there, and the session kept the old build until `/exit`. Audit finding 13 still true. Evidence: 3.
5. **A held startup queue item is auto-sent on a normal launch.** With `held:true`, `HELD-SHOULD-NOT-SEND` was sent and answered on the next normal start. Audit finding 4 confirmed live. Evidence: 3, queued message table.
6. **Strict model pins fail and long tasks time out.** The pinned Qwen3.8 route was answered by Qwen4 (`pinned model ... was not served; qwen/qwen4-35b-a3b-uncensored answered instead. No substitute accepted under a strict pin`), the task ran 301 s and exited 124 with the test file missing. Other runs also showed demotions and HTTP 429. Evidence: 4 Task A; 5; 6.
7. **HookWatch cannot be started and does not stop by itself.** CLI and tests are missing, `bin/hookwatch.js serve` exits 0 silently, server smoke fails, and the process stayed alive past its blocked state and 2,100 s budget (over by 747.5 s) until the runner restart at ~61 min. The canary check also passes on copied docs only. Evidence: 6.

## Area score

**1 PASS, 5 PARTIAL, 0 FAIL out of 6 areas. Score: 4/10.**

PASS: mid-task slash commands live (area 2). PARTIAL: `/split` and team mode (area 1), launcher and install (area 3), real longer tasks (area 4), simple prompts in more shapes (area 5), HookWatch 100k (area 6). No area is fully FAIL, but five areas contain hard failures listed above.

## What is needed from the user

- A real Android/Termux phone test for `install.sh`, launcher, tmux `/split` and `/update`; the VM cannot test the phone shell, `~/storage`, `termux-api`, or Android tmux.
- A policy decision on held queue items: should `held:true` mean "never auto-send" or only "hold until the user resumes"?
- A policy decision on money arithmetic prompts: should a prompt with explicit balances stay in the local evidence lane (and never print `exact cents computed locally` when it does not compute), or should it go to the model with a local checker?
- A decision on `/update` for git checkouts: either make the session re-exec into the installed app, or change the message to say the checkout did not switch.
- A re-run of the 100k HookWatch task to its own exit (or a shorter child timeout) if a clean self-exit record is needed; this run was cut off by a runner restart at ~61 min.
- Fix priority for team finish-check soundness and dead-child handoff, because team mode cannot be trusted until those pass.
