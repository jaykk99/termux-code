# 25 hard prompts on main — round 5 fallback/order fixes, 2026-12-28

Cheap live check of **only cases 1 and 2** after the round-5 fixes, on
`jaykk99/termux-code` main `99b50c3` plus the round-5 changes in this commit.
Work ran in a fresh temp checkout (`/tmp/r6/repo7`), with a fresh temp HOME
and workspace per prompt. Keyless only: no keys, no signup, no local weights,
no provider-cap bypass, no y/N prompt, and no refusal/censorship/safety logic
changes.

## Setup

- Prompts: cases **1** (scraper) and **2** (SQLite ledger) only. Cases 3, 5,
  12 and 20 were not run live.
- Same command and isolated environment as round 3/4, 20-minute wall cap per
  prompt (`R6_WALL_MS=1200000`), both in parallel:
  `bin/termux-code.mjs -C <work> --json --verbose -p - --session|--resume r6-<case> --timeout 60 --provider-wait 120 --outage-wait 120 --build-budget <seconds left>`
- Isolated `HOME` and workspace; `TERMUX_MAX_TOKENS=8192`;
  `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`; key/token environment variables
  removed by the harness; no cap bypass.
- The CLI seeded the case-1 fixture (`site_server.py`, `site/page-01..10.html`).
  Case 2 started empty.
- **Line-count method:** authored artifact lines exclude fixtures, dotfiles,
  `node_modules`, and files written by the independent proof itself
  (`proof_output.jsonl`, `proof_state.json`).
- Output and logs: `/tmp/r6/out-round5c/results.json`, per-prompt `calls.json`,
  `stderr.log`, `stdout.json`, `usage.jsonl`, `route-health.json`, and
  `.termux-code/last-report.md`.

## Per-prompt results

| # | Kind | Calls by route (`usage.jsonl`) | CLI calls | Final exit | Wall time | Wait share | Artifact lines | Proof | Score |
|---:|---|---|---:|---:|---:|---:|---:|---|---|
| 1 | scraper | `kilo/kilo-auto/free` 11, `kilo/recursive/flint-v1.1:free` 8, `blockrun/nvidia/nemotron-3.5-lightning` 4, `inferway/inferway/qwen3.8-27b-uncensored` 3, `blockrun/poolside/laguna-xs-2.1` 2, `inferway/qwen/qwen4-35b-a3b-uncensored` 2, `apiaifree/free-ai` 2, `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` 1, `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` 1, `blockrun/nvidia/nemotron-3-super-120b` 1, `flm/auto` 1, `horde/koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M` 1, `blockrun/stepfun/step-5-preview` 1 | 5 | 1 | 1200.1 s | 56.6% (676.0 s / 1194.6 s) | 167 (`scraper.py` 167) | **FAIL** `py_compile ok; help=true; atomicSource=true; corruptRecovery=false (no state file found); real run exit=1 rows=0 unique=0; stderr AttributeError: 'TokenBucket' object has no attribute 'is_empty'` | 0 / 1 |
| 2 | SQLite ledger | `kilo/kilo-auto/free` 10, `apiaifree/free-ai` 4, `kilo/particle-ai/particle-1:free` 1, `blockrun/stepfun/step-5-preview` 1, `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` 1, `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` 1 | 6 | 1 | 1200.1 s | 46.5% (555.4 s / 1194.6 s) | 70 (`schema.sql` 39, `migrate.py` 31) | **FAIL** `scripts migrate=migrate.py report=none verify=none` | 0 / 1 |

**Live batch score for c1/c2: 0 / 2 proof checks pass. Total authored artifact
lines: 237 (round 4: 0 / 2 proofs and 110 lines for these two cases).**

Both runs ended at the wall budget with `stopReason=budget`,
`completionState=partial`, exit 1. All 11 CLI calls exited 1; all wrote
parseable JSON, 0 zero-byte stdout calls and 0 stale reports.

### Per-route successful call counts (c1 + c2, from `usage.jsonl`)

| Route | c1 | c2 | Total |
|---|---:|---:|---:|
| `kilo/kilo-auto/free` | 11 | 10 | 21 |
| `kilo/recursive/flint-v1.1:free` | 8 | 0 | 8 |
| `kilo/particle-ai/particle-1:free` | 0 | 1 | 1 |
| `apiaifree/free-ai` | 2 | 4 | 6 |
| `flm/auto` | 1 | 0 | 1 |
| `blockrun/nvidia/nemotron-3.5-lightning` | 4 | 0 | 4 |
| `blockrun/poolside/laguna-xs-2.1` | 2 | 0 | 2 |
| `blockrun/nvidia/nemotron-3-super-120b` | 1 | 0 | 1 |
| `blockrun/stepfun/step-5-preview` | 1 | 1 | 2 |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | 1 | 1 | 2 |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | 1 | 1 | 2 |
| `horde/koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M` | 1 | 0 | 1 |
| `inferway/inferway/qwen3.8-27b-uncensored` | 3 | 0 | 3 |
| `inferway/qwen/qwen4-35b-a3b-uncensored` | 2 | 0 | 2 |
| **Total** | **38** | **18** | **56** |

Fast/native routes: 37 calls (Kilo 30, APIsFreeLLM 6, FLM 1). Slow text
fallback routes: **19** calls (BlockRun 9, Inferway 5, Horde 5), down from
**104** slow-route answers in round 4.

## Round-5 rule evidence

### Rule 1 — slow fallback after fast routes, cap 3, bans, printed cap/reason

- The first route plan ordered fast routes first (`flm`, `kilo`, `apisfreellm`,
  `apiaifree`, `abliteratedai`, ...) and listed the slow text-protocol routes
  only after them (`[route-decision] ... | slow no-cap text-protocol fallback:
  blockrun/...`).
- `[call]` now prints the cap and reason. Example lines from
  `c1-scraper/stderr.log`:
  - `[call] call=task wait=6.77s route=kilo/kilo-auto/free slow_cap=0/3 slow_reason=fast route answered; slow fallback not needed`
  - `[call] call=task wait=18.90s route=none reason=other slow_cap=3/3 slow_reason=slow cap reached (3/3): slow routes skipped; next call must write`
- Caps observed on `[call]` lines (ANSI stripped): c1 69 lines — `0/3` 11,
  `1/3` 3, `2/3` 5, `3/3` 39; c2 44 lines — `0/3` 14, `2/3` 1, `3/3` 26.
  Each run logged 24 lines with `slow cap reached (3/3): slow routes skipped`.
- No slice called more than 3 slow routes: slow-route calls stopped at the cap
  in both runs; remaining attempts went to fast routes or ended with
  `No tool-capable route ... Slow fallback cap reached (3/3)`.
- Text-only slow routes lost health and were recorded in
  `.termux-code/slow-fallback.json` with reason
  `text-only reply with no tool call in build task` (c1 banned
  `blockrun/nvidia/nemotron-3.5-lightning`; c2 banned `blockrun/...` routes in
  the observed prompt keys).

### Rule 2 — first deliverable before the second read; write due at 25%

- `[walk-order] Held ...` lines: c1 10 holds, c2 5 holds. Held calls carried
  `WALK_READ_ORDER` (45 mentions in c1, 10 in c2) and did not run.
- First required deliverables landed before the second read: c1 wrote
  `scraper.py` (167 lines) in slice 3; c2 wrote `schema.sql` (39 lines) and
  `migrate.py` (31 lines) in its initial call.
- `WALK_WRITE_DUE` did not fire in these two live runs because either the slice
  ended before 25% of its budget or the first deliverable landed before the
  25% mark. The 25% write gate is covered by the offline regression test.

### Rule 3 — offline regression tests

`tests/25-prompts-round5-fixes-2026-12-28.test.mjs` has three no-network tests
with stub routes that return text-only:
1. slow fallback starts after the fast route, uses exactly 3 slow calls,
   persists bans across slices, and formats the cap/reason on `[call]`;
2. a slow route returning text with no tool call in a build task loses health,
   is banned, and the next slow route can write;
3. walk order holds a second research/read call and enforces the 25% write
   due before any non-write tool call can run.

## Quota and what still fails

- Shared-IP keyless quota blocked completion in both cases: each run hit
  `provider_error`/`http 429`/`http 403` repeatedly, stopped at the 20-minute
  wall budget, and produced no finished proof. The c1 proof fails at runtime
  (`TokenBucket` has no `is_empty`); c2 only landed schema and migration, with
  no seed script, report, or verification script.
- Rule 1 reduced slow-route answers from 104 to 19 and stopped slow calls at
  3/3, but the cap can leave a task with no route able to answer at all when
  every fast route is rate-limited. Rule 2 holds reads and lands the first
  file, but it cannot make a failed provider call write. Full proofs still
  fail under the current keyless quota.
- Bans are stored per prompt key in `.termux-code/slow-fallback.json`. A
  compacted/resumed continuation can use a new prompt key (`continue`), so the
  per-slice cap still applies but the earlier prompt's ban list may not carry
  to the new key.

## Full suite

`npm test` (with `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`) finished with
**4,954 passed / 1 failed** of 4,955 tests (488.0 s). The only failure is
`tests/freeseek-vireonix-capacity-2026-12-28.test.mjs` (`daily capacity sum`),
which also fails on the unchanged `HEAD` checkout (`99b50c3`) in this VM: it
expects `GLM today: 6 used` but gets `0 used`. It is unrelated to the round-5
walk/fallback changes. The round-5 focused tests (115 tests across the new
round-5 file, round-4 file, fast-routes and cli-turn files) all pass.
