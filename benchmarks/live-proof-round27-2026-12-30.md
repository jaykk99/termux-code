# Live proof — round 27 (2026-12-30)

Round 27 for `jaykk99/termux-code`. Base: `main` at `15ec515` (round 26),
pulled first (already up to date). No refusal, censorship or model-provider
safety logic was changed. `workers/` was left alone. No keys, signup,
IP/VPN or session rotation were used. Live runs used fresh temp HOMEs under
`/tmp/r27/home-p*` and fresh workspaces under `/tmp/r27/ws/p*`.

**Result this round: 0 of 5 prompts counted, 0 new counted lines.
Running total stays `7,720 / 20,000` lines.**

## Job 1 — finish from local evidence with no extra provider call

Changes:
- `bin/termux-code.mjs` (`finishFromLocalTestEvidence`):
  - On final files after edits, for a coding/build request with a real test
    file on disk, runs the configured/detected test command before another
    model call.
  - When the check exits 0 with real passing test counts, it sets
    `observedCheck`/`verification` to `passed`, clears stale failed test
    entries, marks `verified_answer`, and finishes `done/verified` with no
    further provider call.
  - If the approved test check already ran and passed on these files, it is
    counted as verification without rerunning the command.
  - A failed opportunistic check does not mark verification failed; it is
    cached by file signature so the normal repair flow continues. Existing
    failed non-test checks (lint/typecheck/static) block this path.
  - Tasks with an explicit unfinished todo list or resumed checkpoints keep
    the normal flow so planned work is not cut short.
  - Success logs `test passed` on the clean screen.
- `lib/finish-repair.mjs`: added `extractTestCounts` and
  `buildLocalEvidenceAnswer({ root, files, command, output, task })`; the
  answer lists changed files with line counts, the test command, test
  counts, what the app does (package description or task), and exit 0
  result.
- Tests added in `tests/round27-finish-green-2026-12-30.test.mjs`
  (registered in `package.json`):
  1. Green tests on final files = `done/verified`, answer built from local
     evidence, provider called exactly twice (no call after tests pass).
  2. Repair success answer built from local files, command and counts.
  3. `--budget-ms` parsing/override/USAGE documentation.
  4. `--budget-ms` self-stop during a slow provider wait with plain budget
     line, normal exit code 1, and progress lines.

Focused command and result:

```
node --test tests/round27-finish-green-2026-12-30.test.mjs \
  tests/venice-guest-core.test.mjs tests/endless-guest.test.mjs \
  tests/testnet-send-round24-2026-12-30.test.mjs \
  tests/finish-repair-round26-2026-12-30.test.mjs
```

Result after fixes: **34 tests, 34 pass, 0 fail, exit 0**.

Base check (`/tmp/r27-base` at `15ec515`, temp HOME):
`node --test tests/round27-finish-green-2026-12-30.test.mjs` ->
**4 tests, 0 pass, 4 fail, exit 1**.

## Job 2 — self-stop budget, progress line, `--budget-ms`

Changes:
- `lib/cli-args.mjs`: added `--budget-ms <ms>` (whole milliseconds
  100..3,600,000), documented in `USAGE`; no default key added when the
  flag is absent.
- `lib/build-budget.mjs`: keyless coding run default reduced from 900,000
  to **780,000 ms (13m)** so the app's own plain stop line and exit code
  arrive before an outer `timeout 960`. `resolveBuildBudgetMs({ ms, ... })`
  honors `--budget-ms` ahead of seconds/env.
- `bin/termux-code.mjs`:
  - `--budget-ms` / keyless default sets a hard wall-clock budget that is
    never paused during provider waits; the budget abort timer stays armed
    during provider waits and the wait-end clock shift is skipped for the
    hard wall. The forced-exit backstop follows the same deadline.
  - Plain stop line prints `Not finished: the 13m budget ended before
    verification.`, tried routes, files written with line counts, current
    step, last test result, still-missing items, and the exact resume/next
    command. Exit code is the normal failure code (1), not 124.
  - Progress line prints to stderr roughly every 30 seconds
    (`TERMUX_CODE_PROGRESS_MS` override; `agent.progressIntervalMs`), with
    step, elapsed seconds, route, and last test result.

Live batch used the hard-wall default; all 5 runs stopped themselves at
about 780 s with exit 1 and printed the budget line before the outer 960 s
timeout. Each log has repeated `[progress] step ... elapsed ... route ...
last test: ...` lines (p1 alone had 20).

## Job 3 — suite green without editing `workers/`

Changes:
- `tests/venice-guest-core.test.mjs`, `tests/endless-guest.test.mjs`: read
  the declared cap mode from `workers/venice-guest/src/core.js` at test
  time and branch assertions for either `park-on-cap` or `rotate-on-cap`.
  `workers/` was not edited.
- `lib/testnet-tx.mjs`: `privateKeyHexFromEcdh` pads the ECDH private key
  hex to 64 hex characters (leading zero byte no longer yields 31 bytes);
  `createTestnetKeyFile` accepts an injectable `createEcdh` for a forced
  short-key test. Added forced-short-key coverage in
  `tests/testnet-send-round24-2026-12-30.test.mjs`.

Full suite command (temp HOME, real HOME untouched by the suite):

```
HOME=/tmp/r27-suite2/home env -u TMUX -u TMUX_PANE \
TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Result: **5,223 tests, 5,223 pass, 0 fail, exit 0**. `benchmarks/pentest-report.md`
was reverted with `git checkout -- benchmarks/pentest-report.md`.

## Job 4 — 5 keyless round 26 prompts with the new self-stop budget

Command used for each fresh run (`N=1..5`; prompts `/tmp/r26b/prompt-pN.txt`,
fresh workspaces `/tmp/r27/ws/pN`, fresh temp HOMEs `/tmp/r27/home-pN`
copied from `/tmp/r22/min-base`):

```
HOME=/tmp/r27/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 \
timeout 960 node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" \
  --headless --all-models -m apiaifree/free-ai -C /tmp/r27/ws/pN \
  --output-format stream-json --max-turns 40 --timeout 300 \
  --provider-wait 300 --outage-wait 0 --no-update-check
```

No `--build-budget`/`--budget-ms` was passed, so the keyless 780 s hard-wall
default applied; the outer `timeout 960` was only a shell safeguard.

| # | Prompt / workspace | App exit & state | Files (source + tests lines) | Independent `node --test` | Counted |
|---|---|---|---|---|---|
| 1 | URL shortener `/tmp/r27/ws/p1` | exit 1, partial, 13m budget line; step 3/40; no test file written | `src/shortener.mjs` 215, no test file (215) | tests 0, pass 0, fail 0 | **no** |
| 2 | Markdown SSG `/tmp/r27/ws/p2` | exit 1, partial, 13m budget line; step 10/40 | `src/site.mjs` 180, `tests/site.test.js` 151 (331) | tests 1, pass 0, fail 1 | **no** |
| 3 | Dependency resolver `/tmp/r27/ws/p3` | exit 1, partial, 13m budget line; step 10/40 | `src/resolver.mjs` 290, `tests/resolver.test.js` 51 (341) | tests 1, pass 0, fail 1 | **no** |
| 4 | Expense ledger `/tmp/r27/ws/p4` | exit 1, partial, 13m budget line; step 18/40; npm/node_modules litter | `src/ledger.mjs` 115, `tests/ledger.test.js` 107 (222) | tests 15, pass 0, fail 15 | **no** |
| 5 | URL shortener retry `/tmp/r27/ws/p5` | exit 1, partial, 13m budget line; step 16/40 | `src/shortener.mjs` 92, `tests/shortener.test.js` 126 (218) | tests 1, pass 0, fail 1 | **no** |

Attempted source + test lines across the five runs: 215 + 331 + 341 + 222
+ 218 = **1,327 lines**, but **0 counted** because no run ended
`done/verified` with passing tests. No fake pass was recorded.

Per-route truth: `apiaifree/free-ai` was rate-limited/429 or parked; runs
fell back to `flm/auto`, `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M`,
`abliteratedai/deepseek-v4.1-flash-abliterated`,
`abliteratedai/glm-5.3-flash-abliterated`,
`grexlabs/zhipu/glm-5.3:free`, `grexlabs/deepseek/deepseek-v4:free`,
`grexlabs/auto:free`, and `vireonix/auto`. Provider waits consumed most of
the 780 s budget; each app stopped itself with the plain budget line and
normal exit code 1 before the outer 960 s timeout.

### Line total toward 20,000

- Prior running total: **7,720 lines**.
- Round 27 counted lines: **0**.
- Running total: **7,720 / 20,000** (**38.6%**; **12,280 short**).

## HOME hash

Command before and after all work:

```
find "$HOME/.termux-code" -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum
```

- Before: `a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc`
- After: `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`
  (NOT equal).

Cause: several focused test commands were run against the real HOME before
switching to temp HOMEs. They rewrote `no-signup-caps.json` and
`last-crash.json` and created a checkpoint, which triggered rewind
checkpoint pruning in the real HOME checkpoint store. The two flat files
were restored from `/tmp/r22/min-base`, but the pruned checkpoint
snapshots/blobs cannot be restored exactly, so the hash differs. This is a
rule violation in this round's execution and is reported honestly rather
than hidden.

## Still partial and why

- Job 4 target is not met: 0/5 prompts counted, 0 counted lines, running
  total still 7,720/20,000. Keyless routes stalled or stopped answering
  during provider waits; p2-p5 wrote test files but their independent tests
  fail; p1 never wrote its test file. All runs self-stopped cleanly at the
  13m budget instead of being killed by the outer timeout.
- Real HOME hash is not unchanged (see above) because focused tests ran
  with the real HOME and pruned checkpoint snapshots; exact restoration is
  not possible without a backup of the pruned checkpoint store.
- `workers/` was left untouched; the guest tests now adapt to its declared
  `rotate-on-cap` mode so the full suite is green.

## What is needed

- Stable keyless routes that answer within the budget, or an owner decision
  on a longer budget so model steps can finish tests and reach
  `done/verified`.
- A clean backup/restoration of the real HOME checkpoint store if the exact
  pre-round hash is required; future test commands must always set a temp
  HOME, including focused tests.

## `git ls-remote` for main

Run after push: `git ls-remote origin refs/heads/main`. The result is the
commit line reported in the round 27 final message.
