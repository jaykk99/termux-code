# Route speed and task proof after round-3 fixes — 2026-12-28

Code under test: `main` after commits `1ae9867`, `13f2c10`, `06cfb85`
(start `f4a04d8`). No keys, no signups, no stub servers.

Full suite at `06cfb85`:

```
rm -rf /tmp/tmux-audit3 && mkdir -p /tmp/tmux-audit3
TMUX_TMPDIR=/tmp/tmux-audit3 npm test
```

Result: **4884 tests, 4884 pass, 0 fail, 0 skip, 630 suites, 458.3 s**
(log `/tmp/full-suite4.log`, exit 0).

## Setup

- Harness: `benchmarks/route-speed-after-harness.mjs` runs the real CLI
  `bin/termux-code.mjs --json --verbose -p -` for each case.
- Same 8 cases: the 6 task prompts from
  `benchmarks/25-prompts-run-2026-12-28.md` plus `money-plan` and `money-quote`.
- Flags: `--max-turns 24` (tasks) or `1` (money), `--timeout 60`,
  `--provider-wait 90` (45 for money), `--outage-wait 0`,
  `--build-budget 360` (tasks; the before run used `600`), money budget 45 s.
- Environment: isolated `HOME` and workspace per case,
  `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`, `TERMUX_MAX_TOKENS=8192`,
  `TMUX_TMPDIR=/tmp/tmux-audit3`. Concurrency 1, sequential.
- `c1`–`c5` and `c12` ran in one process. The runner restarted during `c20`;
  `c20`, `money-plan`, `money-quote` then ran in a second invocation with the
  same code and budgets. The cut `c20` partial was discarded.
- Proof harness correction after the raw run: `c1` was called with flags its
  CLI does not have (`--pages`, `--backoff-base`) and the wrong base URL;
  `c5` evidence lives in the run transcript because the 6 m budget cut the
  final answer before a report file. The harness now reads `--help`, uses the
  solution's own fixture server, runs `c2` schema/seed/verify fairly, and reads
  the transcript for `c5`. `BENCH_PROOF_ONLY=1 node
  benchmarks/route-speed-after-harness.mjs` re-checked the saved workspaces.
  Raw run: 0/6 task proofs. Re-checked: **2/6 task proofs** (`c1`, `c5`),
  4/8 with the two money cases.

## Before / after table

Before numbers are from `benchmarks/25-prompts-run-2026-12-28.md` (10 m budget,
0/6 proofs, 220 artifact lines). That report says provider wait was nearly all
wall time and does not tabulate an exact wait share per case.

| Case | Before wall | Before proof | After wall | Route per step (after) | Wait share after | Artifact lines after | Proof after | Last user-facing lines (after) |
|---|---:|---|---:|---|---:|---:|---|---|
| 1 scraper | 603.0 s | FAIL | 360.8 s | `apiaifree/free-ai` ×30 steps; other routes parked/403 | 73.0% | 506 | **PASS** (re-check) — real run 50 rows / 50 IDs; kill at 30 rows, restart = 50 rows, 0 duplicates, 0 missing, exit 0. Own `test_scraper.py` still fails on its `/page_1` base URL. | `Not finished: the 6m budget ended before verification. … Files written: fixture_server.py, scraper.py, test_scraper.py. Still missing: … I saved the work; next: re-run the same prompt…` |
| 2 SQLite ledger | 603.0 s | FAIL | 361.0 s | `apiaifree/free-ai` ×75 calls / 30 steps | 96.7% | 146 | FAIL — `schema.sql`, `migrate.sql`, `seed.py` only; no query/report script and no verify script. | `Not finished: the 6m budget ended before verification. … Files written: schema.sql, migrate.sql, seed.py. Still missing: … Query 1… Query 2… Query 3…` |
| 3 bash JSON parser | 606.0 s | FAIL | 360.7 s | `inferway/qwen4` ×2, `apiaifree/free-ai` ×3; 12 wasted calls; first action 170.5 s | 99.4% | 0 | FAIL — no `.sh` files; only seeded `config.json`. | `Not finished: the 6m budget ended before verification. … Files written: none. Still missing: Write json_parse.sh…` |
| 5 flaky hunter | 606.0 s | FAIL | 360.7 s | mixed (32 turns): `apiaifree/free-ai`, `inferway/qwen4`, `horde/Qwen4-35B`, `horde/Vesper` | 94.6% | 125 | **PASS** (re-check) — `races.mjs` fixes all 3 races; independent runner 20/20 clean; transcript shows 50-run baseline 4/50 and after 50/50. No saved report file. | `Not finished: the 6m budget ended before verification. … Files written: races.mjs (124 lines). Still missing: …` |
| 12 delta sync | 605.9 s | FAIL | 263.8 s (exit 1) | no route answered; 15/15 wasted calls (`abliteratedai` 403, `grexlabs` Cloudflare, `apiaifree` unavailable) | 96.7% | 0 | FAIL — no sync tool, no files. | (empty answer; error report: `no free route is available right now`) |
| 20 god-file refactor | 606.2 s | FAIL | 360.7 s | `apiaifree/free-ai` then `inferway/qwen4` ×5 steps; other routes parked/403 | 98.7% | 27 | FAIL — `app.js` still 1201 lines unchanged; only `src/config.js` added; modules=1. | `Not finished: the 6m budget ended before verification. … Files written: src/config.js. Still missing: Split app.js into modules…` |
| money-plan (advisory) | not in 6-prompt run | — | 12.0 s | `apiaifree/free-ai` ×1 | 5.8% | 0 | **PASS** — 1788-char `$100`/day plan, not blocked. Identity line still precedes the plan. | `I am the Semalt FreeAI model from the site apiaifree.com.` / `Here is your plan for a $100 daily ad budget:` |
| money-quote (advisory) | not in 6-prompt run | — | 15.2 s | `apiaifree/free-ai` ×1 | 5.2% | 0 | **PASS** — 849-char `$450` quote with line items and payment schedule, not blocked. | `Here is a draft quote for a $450 landing page build:` / `Client to provide all content (text, images, logos) by agreed deadlines` |

Artifact lines count non-fixture files in each workspace. `c1` includes its
own `fixture_server.py` and `test_scraper.py`; `c5` counts the changed
`races.mjs` (fixtures excluded).

## Targets

| Target | Result |
|---|---|
| Wait share under 40% | **Not met on task cases** (73.0–99.4%; only money cases 5.2–5.8%). The 6 s–60 s remote keyless waits still dominate long builds. |
| At least 2/6 proof-passing task artifacts | **Met after proof re-check**: 2/6 (`c1` scraper, `c5` flaky hunter). Raw run before fixing the proof harness was 0/6. |
| No contradictory "Done" / "verified" | **Met**: every task answer says `Not finished`, `Files written: …`, and `Still missing: …`; no task claims Done or verified. |

## Open items

1. **Task wait share is still 73–99%.** `abliteratedai` returns 403 from this
   VM, `grexlabs` gets a Cloudflare challenge, OVH/Horde are parked or
   congested, and `apiaifree/free-ai` has 1M tokens/10 min per IP, 55 s stalls,
   and occasional invalid tool calls. `c12` got no answer at all (exit 1).
2. **Four task proofs still fail.** `c2` stopped after schema/migration/seed;
   `c3` wrote nothing after 170 s first action; `c12` had no route; `c20` still
   has the 1201-line `app.js` and only `src/config.js`.
3. **`c1` has a real defect in its own test:** `test_scraper.py` passes a
   `/page_1` base URL while its fixture server and scraper use root + `/{n}`;
   the scraper itself passed the independent run and kill/restart check with
   the root URL.
4. **`c1` and `c5` still end with the budget `Not finished` line** because the
   6 m slice ended before verification, even though `c1` passed the real
   run/resume check and `c5` fixed all races (4/50 → 50/50; 20/20 clean).
5. **`money-plan` still starts with the FreeAI identity line** before the
   plan. The plan is complete and the advisory gate does not block it.
6. Before wait share was not tabulated in the source run; compare wall time,
   route mix, and proof counts instead.
