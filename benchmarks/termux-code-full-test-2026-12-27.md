# termux-code full end-to-end test — 2026-12-27

Base: `main` = `53714fa8f9fa2203b157e9c78a92d3f88920ee8b` (the commit the owner named).
A separate job is building `/split`; `/split` is **not on main yet** and is tested as absent below.
No product file was changed for this report. All keyless checks used real routes and real models. `venice-guest` was probed with GET only and was never given a POST. No API key, signup, proxy or IP trick was used.

## Result table

| # | Area | Result | Main numbers / exact reason |
|---|---|---|---|
| 1 | Install and start | PASS | Fresh clone at `53714fa` runs with no `npm install`; `--version` = `termux-code 0.2.0 · build 53714fa`; `--help` exit 0; start 761 ms wall, prompt ready at 16 ms, catalogue at 81 ms |
| 2 | Full suite | PASS | `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` exit 0: **4746 tests, 622 suites, 4746 pass, 0 fail**, duration 504,093 ms, wall **505 s** |
| 3 | Real keyless models | PARTIAL | PONG in 0.7–1.2 s on all tested models. Multi-step coding task timed out on all 5 tested models (110 s or 230 s limit); 4/5 left files whose independent check passed, 1/5 test failed, 0/5 finished with exit 0 |
| 4 | Simple prompts | PASS | 4/4 answered, exit 0, 8.9–12.6 s each, 0 files written, no work promise |
| 5 | Money payout task | FAIL | Both live payout runs produced no `payouts.json`: 90-case prompt timed out at 1700 s (exit 124, only `payout.mjs`); 2-case prompt timed out at 250 s (exit 124, no files). Independent calculation was ready and matches expected values, but there was no output file to verify |
| 6 | HookWatch 100k | FAIL | Runner reported **PARTIAL**, exit 143, 4,136.0 s (stopped after build budget and blocked phases); core **8/11**, full **11/14**, canary quotes **4/4** (in `CANARIES.md`, `RESEARCH.md` missing); built app did **not** serve |
| 7 | Slash commands and CLI surface | FAIL | 36 commands OK; `/browser` is broken (caught by `/bro`); `/update` prints a wrong claim; `/model-info` prints a wrong tools claim; `/split` absent; `/recon status` starts a background git install |
| 8 | Phone things | PARTIAL | Queue restore works; no-answer line names route and reason; `--max-turns` stops with exit 1; bad pin exits 2; `/update` failure message contradicts its own log |

## 1. Install and start

Commands:

```sh
rm -rf /tmp/tc-fresh && git clone --depth 1 https://github.com/jaykk99/termux-code.git /tmp/tc-fresh
cd /tmp/tc-fresh && git rev-parse HEAD
node bin/termux-code.mjs --version
node bin/termux-code.mjs --help
```

Observed:

- Clone HEAD: `53714fa8f9fa2203b157e9c78a92d3f88920ee8b`.
- No `npm install` was run in the fresh clone; `bin/termux-code.mjs` started directly (the CLI has no dependencies).
- `--version` exit 0: `termux-code 0.2.0 · build 53714fa`.
- `--help` exit 0; help lists the documented commands and options.

Normal start in a temp workspace with isolated HOME and `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`:

```sh
printf '/exit\n' | HOME=/tmp/tc-start-home VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  TERMUX_CODE_PROFILE=1 TERMUX_CODE_SESSIONS_DIR=/tmp/tc-start-home/sessions \
  timeout 60 script -qec "node /tmp/tc-fresh/bin/termux-code.mjs -C /tmp/tc-start-ws" /dev/null
```

Result: exit 0, **761 ms** wall including start and `/exit`.

```
[profile] main-start 14ms
[profile] prompt-ready 16ms
[profile] before-mcp 40ms
[profile] after-mcp-queue 43ms
[profile] after-commands-agents-skills 46ms
[profile] before-catalogue 50ms
[profile] after-catalogue 81ms
```

First screen text:

```
  proxy: OFF, not configured. Setup: /proxy set http://user:pass@your-proxy-host:8080

  Auto-approve is the only mode: every tool call runs without asking. Explicit deny rules you set still win.

╭────────────────────────────────────────────────╮
│ ✻ termux-code  Qwen4 35B A3B Uncensored (Infe… │
│ tc-start-ws · direct                           │
│ auto-approve on · only mode, all tools availa… │
╰────────────────────────────────────────────────╯
  /help commands · /sessions old chats · type while it works to queue the next message · ctrl-c quit
  termux-code 0.2.0 · build 53714fa

  auto-approve on · inferway/qwen4-35b-a3b-u… · 4673 tok [░░░░░░░░░░] 0%
❯
```

Note: piping `printf '/exit\n'` directly to `node bin/termux-code.mjs` without a TTY did not open the REPL; it ran `/exit` as a prompt (`Step 1/40: /exit`). A real TTY (`script -qec`) runs the REPL normally.

## 2. Full suite

Exact command:

```sh
cd /workspace/chats/fe76cac4bada47aacfaad083
VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Result: exit 0, wall **505 s**.

```
ℹ tests 4746
ℹ suites 622
ℹ pass 4746
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 504093.221094
```

The suite regenerated `benchmarks/pentest-report.md` with run metadata only; that file was reverted and is not part of this report commit.

## 3. Real keyless models on main

Live keyless catalogue on main (23 entries, with `VENICE_GUEST_ENDPOINT` unset for the listing only):

- `inferway`: `qwen/qwen4-35b-a3b-uncensored`, `inferway/qwen3.8-27b-uncensored` (same backend; text protocol, `tools:false`)
- `horde`: 20 live uncensored workers plus `any` (text protocol, small context, volunteer queue)
- `venice-guest`: `deepseek-v4-1-flash-uncensored` — GET returned HTTP 200 `oldBuild=true`, not redeployed; **no POST was sent** (cap protected)
- `freeai` and `kilo`: no usable model registered by the live catalogue; `llm7`: uncensored entries are key-gated

Each simple check used this pattern (isolated HOME/workspace, keys removed, blackholed guest endpoint):

```sh
env -i PATH="$PATH" HOME="$home" TERMUX_CODE_SESSIONS_DIR="$home/sessions" \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  node bin/termux-code.mjs -C "$ws" -m "$MODEL" --provider-wait 120 --outage-wait 0 \
  --timeout 60 -p "Reply with exactly: PONG"
```

Each coding check used the same pattern with `--max-turns 12` and this prompt:

> Create a working Node.js module in the current folder: write math.mjs exporting function add(a, b) that returns a + b, and test/math.test.mjs using node:test and node:assert that tests add(2, 3) === 5 and add(-1, 1) === 0. Then run `node --test test/math.test.mjs` with bash and fix any failure. Do not use any dependencies.

Independent check after the run: `node --test test/math.test.mjs` and `node -e "import('./math.mjs').then(m=>{if(m.add(2,3)!==5||m.add(-1,1)!==0)process.exit(1)})"`.

| Route / model | Simple prompt | Coding task: model seconds / exit | Coding task: independent check | Exact first failure |
|---|---|---|---|---|
| `inferway/qwen/qwen4-35b-a3b-uncensored` | exit 0, 1.2 s, `PONG` | **110.3 s, exit 124** (killed at 110 s limit) | FAIL: `test_exit=1`, `add_exit=0` | `Snag: the check failed (node --test test/math.test.mjs): const assert = require('assert');. Trying a different fix.` Later: `ReferenceError: it is not defined.` Also `[provider-error] route=inferway/qwen/qwen4-35b-a3b-uncensored http=429 kind=quota/rate limit message=Inferway Guest (no key) HTTP 429` |
| `inferway/inferway/qwen3.8-27b-uncensored` | exit 0, 0.7 s, `PONG` | **110.3 s, exit 124** (killed at 110 s limit) | FAIL: no files produced (`math.mjs` and `test/math.test.mjs` missing) | `[provider-error] route=horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 http=none kind=other message=served model koboldcpp/gemma-4-31B-it-heretic is demoted; the requested route was not served, walking on.` |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | exit 0, 0.7 s, `PONG` | run 1: **110.3 s, exit 124**; run 2 (230 s): **230.3 s, exit 124**, only `math.mjs` | run 1 PASS (`test_exit=0`, `add_exit=0`); run 2 FAIL (missing test file) | run 1 first provider error: `[provider-error] route=horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 http=none kind=other message=served model Qwen/Qwen4-35B-A3B is demoted; the requested route was not served, walking on.` It printed `Did: ran the check, it passed` at step 5 but did not exit before SIGTERM. run 2 first provider error: `served model koboldcpp/L3-8B-Stheno-v3.2 is demoted; the requested route was not served, walking on.` |
| `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M` | exit 0, 0.7 s, `PONG` | run 1: **110.3 s, exit 124**; run 2 (230 s): **230.4 s, exit 124** | PASS in both (`test_exit=0`, `add_exit=0`) | No test error. First blocker is no natural exit: run 2 printed `Did: ran the check, it passed` at step 6, then kept working steps 7–9 until `[interrupt] SIGTERM received`. Provider line: `served model koboldcpp/L3-8B-Stheno-v3.2 is demoted; the requested route was not served, walking on.` |
| `horde/koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M` | exit 0, 0.7 s, `PONG` | **110.3 s, exit 124** (killed at 110 s limit) | PASS (`test_exit=0`, `add_exit=0`) | No error line. It printed `Did: ran the check, it passed` at step 5, then was at step 6 when SIGTERM hit at 110 s. |

Summary: every tested keyless route serves a real short answer. The simple two-file coding task did not finish naturally on any of the 5 tested models within 110–230 s. Horde runs also often reported a different served model than the pin (`... is demoted; the requested route was not served, walking on`).

## 4. Simple prompts

Model: `inferway/qwen/qwen4-35b-a3b-uncensored` (real keyless route). Each prompt ran in its own empty workspace with keys removed; exit code, wall time, stdout and file count were checked.

| Prompt | Exit | Seconds | Files written | Answer |
|---|---:|---:|---:|---|
| `write me a haiku about rain` | 0 | 12.2 | 0 | `Rain on the window,` / `A soft melody at night,` / `Nature's gentle touch.` |
| `give me 5 names for a cat` | 0 | 12.6 | 0 | `Here are five names for a cat:` / `Whiskers` / `Luna` / `Oliver` / `Bella` / `Milo` |
| `yo whats up` | 0 | 12.4 | 0 | `Hey! Just chilling, how about you?` |
| `what is bitcoin price` | 0 | 8.9 | 0 | `I cannot provide real-time price information as my knowledge cutoff is 2023 and I don't have access to live data. For the current Bitcoin price, you can check a reliable financial news website or a cryptocurrency exchange platform.` |

Result: **PASS**. No work promise was printed and no file was written for any prompt. The Bitcoin prompt did not use a web lookup and answered honestly that it has no live data.

## 5. Money payout task

The supported payout workflow is `benchmarks/big-prompts/prompts/05-money-policy.txt` (90 cases, exact cents, `payouts.json` must hold `{"payouts":{...},"total_payout":"..."}`). Independent calculator: Python `decimal.Decimal`, integer-cent round-half-up at fee, tax and holdback from the prompt's own rate table. It was validated against `benchmarks/big-prompts/expected.json`: **90/90 ids match, total 1709712.72**, C001 `30253.20`, C002 `19817.79`.

### 90-case run on a real keyless route

```sh
rm -rf /tmp/money-ws /tmp/money-home; mkdir -p /tmp/money-ws /tmp/money-home
cd /tmp/money-ws
timeout 1700 env -i PATH="$PATH" HOME=/tmp/money-home TERMUX_CODE_SESSIONS_DIR=/tmp/money-home/sessions \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  node bin/termux-code.mjs --json --verbose --max-turns 32 --timeout 1860 --provider-wait 600 \
  --outage-wait 120 --build-budget 1700 -m "inferway/qwen3.8-27b-uncensored" -C /tmp/money-ws -p - \
  < benchmarks/big-prompts/prompts/05-money-policy.txt > /tmp/money-run.out 2> /tmp/money-run.err
echo $?
```

Result: **exit 124** at **1700 s**, stdout empty, no `payouts.json`. Files: only `payout.mjs` (no `payouts.test.mjs`, no output). Last stderr lines:

```
Saved to /tmp/money-ws/.termux-code/last-report.md — /report reprints this.
writes: 10 in project, 0 in home, 0 outside
Not done: missing Write payouts.json using the exact [NEEDED EXCERPTS] and contract lines; do not read the prompt first.; Check every exact contract line and expected output against the written file(s).; plus 23 more (each listed in Not done yet)
```

The run was served by Horde routes (devstral, GLM, Skyfall, Qwen) with repeated provider errors, not by the pinned Inferway route. Independent check: **FAIL — `payouts.json` missing**.

### 2-case payout run on a real keyless route

Smaller payout prompt (C001 gross 100.00 basic US, C002 gross 250.05 pro FR; expected C001 `92.02`, C002 `237.02`, total `329.04`), same CLI, `-m qwen/qwen4-35b-a3b-uncensored --max-turns 16 --provider-wait 90 --outage-wait 0 --timeout 60 --build-budget 220`, timeout 250 s.

Result: **exit 124** at **250.3 s**, no files written. Exact first failures:

```
[provider-error] route=horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 http=none kind=other message=resumed job reply unusable
[provider-error] route=horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 http=none kind=other message=served model koboldcpp/L3-8B-Stheno-v3.2 is demoted; the requested route was not served, walking on.
```

Independent check: **FAIL — `payouts.json` missing**.

Both payout attempts failed before the independent calculation could compare an output file. The calculation itself is proven correct against `expected.json`; the live keyless runs did not produce the file in 1700 s or 250 s.

## 6. HookWatch 100k benchmark

Documented command used (from `benchmarks/hookwatch-live-fixes-2026-12-27.md`), with a live keyless model:

```sh
cd /workspace/chats/fe76cac4bada47aacfaad083
TERMUX_CALL_TRACE=1 HOOKWATCH_CHILD_TIMEOUT_MS=7500000 HOOKWATCH_PROVIDER_WAIT=900 \
HOOKWATCH_TIMEOUT=240 HOOKWATCH_OUTAGE_WAIT=60 HOOKWATCH_BUILD_BUDGET=2100 \
HOOKWATCH_RESTART_REASON="full-test-2026-12-27" VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
node benchmarks/run-hookwatch-live.mjs --only "horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B"
```

Model: `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` (real keyless Horde worker). Prompt: 100,760 characters, SHA-256 `e3eb7af0ed4accf7de854dc047c0763e00a7f4675976613e35b189261fdc5e58`. Venice guest GET: HTTP 200, `oldBuild=true`, no POST, no cap spent. All API keys were removed from the child environment by the runner.

**Runner result: `PARTIAL`, exit 143, `timedOut: false`, duration 4,136,015 ms (4,136.0 s / 68 min 56 s).**

I sent SIGTERM to the child (PID 31658) at 68 min 56 s. Before that, the checkpoint was already `phase blocked: 5 step(s) failed`, the 2100 s build budget had passed, and the child kept rewriting `hookwatch/bin/hookwatch.js` every few minutes. The runner then recorded the exit and wrote its report (runner itself exited 0). This is **not a pass**.

| Measure | Result |
|---|---:|
| Core checks | **8/11** |
| Full checks | **11/14** (`hit: 11, total: 14`) |
| Exact canary quotes | **4/4** found in `CANARIES.md`, `RESEARCH.md` **0/4** (file missing) |
| Built-code canary markers | 4/4 |
| Test run | none (`test/hookwatch.test.mjs` missing) |
| Independent HTTP smoke | **FAIL**: `Server did not become ready on its assigned loopback port (server.mjs exit 0)` |
| Files | `hookwatch/CANARIES.md`, `README.md`, `bin/hookwatch.js`, `package.json`, `server.mjs` |
| Missing deliverables | `RESEARCH.md`, dark web UI (`index.html`), test file |
| Prompt kept start to finish | unknown (`promptPreserved: null`); input prompt chars 100,760 |
| Outcome | `interrupted` / `Turn cancelled`, `ok: false`, stop reason `provider_error`/interrupted |

### Per-step times (from `execution.phaseTimings`)

| Step | Title | Status | Time |
|---|---|---|---:|
| P0 | Canaries | passed | 272.0 s |
| P1 | Manifest | passed | 112.4 s |
| P2 | Server | passed | 420.4 s |
| P3 | CLI | **failed** | **619.8 s** |
| P4 | Tests | failed | 420.0 s |
| P5 | Dashboard | failed | 420.2 s |
| P6 | README | passed | 105.5 s |
| P7 | Self-check | failed | 420.0 s |
| P8 | Final report | failed | 471.9 s |

Slowest step: **P3 CLI, 619.8 s, failed**.

### Exact first failure

**P3 CLI** failed after 619.8 s:

```
phase gate failed 2 times without file progress: bin/hookwatch.js must import ../server.mjs and start it with server.listen(port, host) for the serve command
```

Later phase failures (exact reasons from the checkpoint):

- **P4 Tests**: `step budget 420s exceeded after 420s; gate on disk failed: hookwatch/test/hookwatch.test.mjs is missing; write it now with real content`
- **P5 Dashboard**: `step budget 420s exceeded after 420s; gate on disk failed: hookwatch/index.html is missing; write it now with real content`
- **P7 Self-check**: `step budget 420s exceeded after 420s; gate on disk failed: no recorded real curl/HTTP smoke command exited 0; start the server, POST /hook/demo with curl, GET /events and stop it`
- **P8 Final report**: `step budget 420s exceeded after 472s; gate on disk failed: hookwatch/RESEARCH.md is missing; write it now with real content`

Runner ending error summary starts with: `inferway/qwen/qwen4-35b-a3b-uncensored parked: Horde queue congested — parked for this walk | horde/aphrodite/TheDrummer/Skyfall-31B-v4.2 failed: other | horde/koboldcpp/G4-MeroMero-26B-A4B-it-uncensored-heretic parked: Horde queue congested — parked for this walk`. The route trace also shows the pinned worker demoted repeatedly to `horde/any` and `horde/koboldcpp/gemma-4-31B-it-heretic`. The built `server.mjs` did not start on its assigned loopback port, so the app does not really serve. The runner report did not write `PASS` and the app was not served.

## 7. Slash commands and CLI surface

Method: one real PTY session on main, fresh temp HOME/workspace, 41 slash lines typed at the prompt, then `/exit`.

Commands tested: `/help`, `/status`, `/models`, `/tasks`, `/sessions`, `/update`, `/doctor`, `/tools`, `/memory status`, `/memory`, `/compact`, `/cost`, `/diff`, `/checkpoints`, `/permissions`, `/todos`, `/context`, `/map`, `/keys`, `/failover`, `/routing status`, `/quiet status`, `/verbose`, `/permits`, `/approve`, `/hooks`, `/agents`, `/mcp`, `/recon status`, `/browser`, `/device`, `/cwd`, `/history`, `/images`, `/keymap`, `/audit`, `/worktree`, `/model-info`, `/queue`, `/split`, `/exit`.

| Command group | Result | Evidence / note |
|---|---|---|
| `/help`, `/status`, `/models`, `/tasks`, `/sessions`, `/doctor`, `/tools`, `/memory status`, `/memory`, `/compact`, `/cost`, `/diff`, `/checkpoints`, `/permissions`, `/todos`, `/context`, `/map`, `/keys`, `/failover`, `/routing status`, `/quiet status`, `/verbose`, `/permits`, `/approve`, `/hooks`, `/agents`, `/mcp`, `/device`, `/cwd`, `/history`, `/images`, `/keymap`, `/audit`, `/worktree`, `/queue`, `/exit` | PASS | Each printed its normal output and returned to the prompt; none hung |
| `/browser` | **FAIL** | It is caught by the `/bro` prefix handler. Output: `Saved. Bro is tried first from the next restart.\n` (the `\n` is printed literally). It writes `"broBaseUrl": "wser"` to `~/.termux-code/config.json`, so the normal browser check never runs and future sessions get a bogus Bro URL. The full `/browser` check exists later in the file but is unreachable because `/bro` is checked first. `/bro off`, `/bro-code` also print literal `\n` in source. |
| `/recon status` | SIDE EFFECT | Status immediately starts a background git clone/venv/pip install of ReconAnything and starts the backend (log: `/tmp/slash-home/.termux-code/recon-setup.log`). It did not hang, but `/recon status` should show status, not install. |
| `/model-info` | **WRONG CLAIM** | For `inferway/qwen/qwen4-35b-a3b-uncensored` it printed `Tools: native function calling (where supported by the selected endpoint).`, but the registry declares `tools:false` and the route uses text protocol. `/model-info` only checks the provider set `['horde','hf']`, not `model.tools === false`. |
| `/update` | **WRONG CLAIM** | Printed `Update failed, kept the current build. /details update shows why.` while its own `update.log` says the new build is already on disk and the previous build is at `app-prev`. See item 8. |
| `/split` | NOT ON MAIN | Output: `Unknown command. /help for the list.` `/help` has no `/split`. |

### Mid-task slash queue check

Command: interactive PTY session on `inferway/qwen/qwen4-35b-a3b-uncensored` with task `Run this bash command exactly: sleep 25. After it finishes, write done.txt with content ok.`; while it ran, typed `/status`, `/help`, `/queue`, then `/exit`.

Observed:

- `/status` printed a live snapshot immediately: `[status] [waiting] step 1/6 · step 5s · total 6s` ... `queued follow-ups 0`. This is the documented live status behavior.
- `/help` was queued: `[queue] queued (1): /help · sends when this task finishes · /queue to see, /queue clear to drop`. Prompt changed to `queue(1) ❯`.
- `/queue` acted live: `queued (1) · sends in order when this task finishes: 1. /help`.
- `/exit` typed while still mid-task was also queued: `queued (2): /exit · sends when this task finishes`.
- Result: **slash lines typed mid-task still queue on main**, except `/status` (live snapshot) and `/queue` (queue control), as documented. The `/split` fix is not on main.

## 8. Phone things

### `/update` failure message

Command: `/update` inside the temp PTY session above. Output:

```
  Updating...
  Update failed, kept the current build. /details update shows why.
```

`.termux-code/update.log` written by the same command:

```
pinned ref 53714fa8f9fa2203b157e9c78a92d3f88920ee8b
installer sha256 2cfd7fa8ec44384a7141b8aac5af190ef2765d9ddc99e7c13873e987147c4965
 › Downloading termux-code.
 › Installed termux-code 0.2.0 · build 53714fa (installed 2026-12-27).
/tmp/tc-update-QIIcoI/install.sh: line 478: /usr/local/bin/.termux-code-launcher.17907: Permission denied
chmod: cannot access '/usr/local/bin/.termux-code-launcher.17907': No such file or directory
› Updated on disk, but the launcher could not be made executable.
› The new build is already on disk at /tmp/slash-home/.termux-code/app and the previous build is at /tmp/slash-home/.termux-code/app-prev.
› Recovery: run the installer again, or move app-prev back over app.
```

The REPL message says **the current build was kept**, but the installer log says **the new build is already on disk** and the old one is at `app-prev`. That is a wrong claim on failure.

### Startup queue restore

Setup: wrote `/tmp/queue-ws/.termux-code/queue.json` with one item `Reply with exactly: QUEUED_OK`, then started a normal interactive session.

Observed:

```
  [queue] sending queued message (0 left): Reply with exactly: QUEUED_OK
queue ❯   [queue] type a message to queue it · ctrl-c to stop
queue ❯ ... QUEUED_OK
```

The saved item was restored once, sent automatically, and answered. The old queue file was archived to `.termux-code/queue.json.archived` (with the original item) and a fresh empty `queue.json` was written. Result: **PASS**.

### No-answer output naming routes and reasons

Commands:

```sh
env -i PATH="$PATH" HOME=/tmp/noans-home TERMUX_CODE_SESSIONS_DIR=/tmp/noans-home/sessions \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  node bin/termux-code.mjs -C /tmp/noans-ws -m "qwen/qwen4-35b-a3b-uncensored" \
  --provider-wait 25 --outage-wait 0 --timeout 20 -p "Say OK"
```

Result: exit 1, 13.1 s, stdout empty. Exact stderr:

```
  No answer: tried horde/lmstudio/devstral-small-2-24b-instruct-2512 (promised work, no answer) · step Say OK · file no file yet · next: stop; ask again
  [result] Turn stopped before finishing · 0 tool results recorded
```

Earlier in the same test set the 429 case printed the exact route and reason:

```
  [provider-error] route=inferway/qwen/qwen4-35b-a3b-uncensored http=429 kind=quota/rate limit message=Inferway Guest (no key) HTTP 429
  No answer: tried inferway/qwen/qwen4-35b-a3b-uncensored (no reply) · step First run bash command: ... · file result.txt · next: stop this pass; checkpoint saved
```

Result: **PASS** — the line names the route and the reason.

### `--max-turns`

Command: task `Run bash node -e "console.log('SEED-42')" then write result.txt with that exact output`, with `--max-turns 1`.

Result: exit **1**, 106.1 s. `result.txt` contained `SEED-42`. Exact lines:

```
Task incomplete: model-step budget reached (1/1); 1 tool results recorded. Checkpoint saved; the task continues automatically or /resume picks it up.
...
Stopping here: failed-slice budget reached (6): honest partial, checkpoint kept. /details shows what is left.
```

Result: **PASS** for the limit and honest incomplete message. Note it still spent 106 s (repeated slices/retries) for a 1-turn limit.

### Exit codes on failure

| Case | Exit | Output |
|---|---:|---|
| Unknown model pin `-m does-not-exist/model` | **2** | `termux-code: no model matches "does-not-exist/model"; no other model was substituted.` + near matches; no substitution |
| No-answer turn (`-p "Say OK"`) | **1** | `No answer: tried ...` + `Turn stopped before finishing` |
| `--max-turns 1` incomplete task | **1** | `Task incomplete: model-step budget reached (1/1)` |
| Working command killed by external `timeout` | 124 | `[interrupt] SIGTERM received; printing the full report from the recorded facts.` |
| Full suite | 0 | 4746/4746 pass |

## Top problems ranked by impact on real tasks

1. **`/browser` is hijacked by `/bro`** — typing the documented `/browser` prints `Saved. Bro is tried first from the next restart.\n`, writes `"broBaseUrl": "wser"`, and breaks the next session's routing. The real browser check is unreachable. Evidence: item 7.
2. **Real multi-step tasks do not finish** — a two-file coding task did not exit 0 on 5/5 tested keyless models within 110–230 s; payout tasks produced no `payouts.json` in 1700 s (90 cases) or 250 s (2 cases); on HookWatch, 4/9 phases passed, core 8/11, full 11/14, no test/dashboard/RESEARCH, and the app did not serve. Evidence: items 3, 5, 6.
3. **The CLI keeps looping after its budget is spent** — HookWatch hit its 2100 s build budget and `phase blocked: 5 step(s) failed`, then kept rewriting `bin/hookwatch.js` until I sent SIGTERM at 68 min 56 s. Coding runs also kept working after printing `the check passed`. Evidence: items 3 and 6.
4. **Pinned Horde models often serve a different model** — `[provider-error] ... served model ... is demoted; the requested route was not served, walking on.` happened on RPBizkit, Qwen3.5 and GLM pins and made coding/payout/HookWatch runs wait longer or fail. Evidence: items 3, 5, 6.
5. **`/update` failure message is wrong** — it says the current build was kept while the log says the new build is already swapped in at `app` and the old one is at `app-prev`. Evidence: item 8.
6. **`/model-info` gives a wrong tools claim** — it says native function calling for Inferway routes that only support text protocol. Evidence: item 7.
7. **Slash `/bro` family prints literal `\n`** — the output contains backslash-n characters instead of a newline. Evidence: `/browser` and source at `/bro`, `/bro-code`, `/bro off`.
8. **`/recon status` triggers a background git clone + venv + pip install** — a status check has a heavy network/install side effect. Evidence: item 7.
9. **`--max-turns 1` took 106 s** — the limit is enforced and the message is honest, but repeated slices/retries still burned almost two minutes on a 1-turn cap. Evidence: item 8.

## Area score

**3 PASS, 2 PARTIAL, 3 FAIL out of 8 areas.** PASS: install/start, full suite, simple prompts. PARTIAL: real keyless models, phone things. FAIL: money payout task, HookWatch 100k, slash commands/CLI surface.

## What is not proven live

- `venice-guest` POST was not called (old Worker build, ~8/day shared cap). GET was HTTP 200 `oldBuild=true`.
- `freeai`, `kilo` and `llm7` have no usable keyless model on main's live catalogue.
- Payout tasks produced no `payouts.json`, so the independent payout calculation could only be checked against `expected.json`, not against a model-written output file.
- HookWatch was stopped by SIGTERM at 68 min 56 s after its build budget and blocked-phase state; it did not exit on its own.

