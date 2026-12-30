# Round 22 live proof — 2026-12-30

This round ran live proof work in a temporary HOME and temporary workspaces.
Real `$HOME/.termux-code` was restored from the round-start snapshot and its
final hash matches the round-start hash. `workers/` was not touched. Normal
keyless routes are called **normal-route**; only `-m auto` routes are called
**uncensored**.

## Result summary

| Part | Result | Honest limit |
|---|---|---|
| A1 model-written multi-file Node project | Files written by the app, `node --test` 8/8 passed inside the run | Run ended `partial` / `open_errors` after 54 turns; not a clean final answer |
| A2 live money read | **Pass** — ended `done` at the answer, no loop/cancelled/partial | None for this run |
| A3 one auto run truth line | Real auto run **passed** on `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`; all-out truth line was **not** produced from a real failed attempt | See A3 below |
| A4 route labels | Normal-route for A1/A2/Part B; uncensored only for A3 | None |
| B five breadth prompts | 5/5 projects pass their own tests (20/20 tests); **2,062 lines** added (1,535 source + 527 test) | B1/B2 final answer text came from a guardrail fallback; B3 was stopped after its tests passed |

Bug fixed: headless stateless one-shot skipped the terminal-finish branch for a
complete non-coding answer, so the money answer could take another model step.
`bin/termux-code.mjs` now allows the late complete-answer branch for a
stateless run only when it changed no files and did not request verification
or a verify command; coding/verify/checkpoint runs keep their existing path.
Regression test `tests/live-proof-round22-2026-12-30.test.mjs` in
`package.json` `testFiles` failed before the fix (`3 !== 2`, exit 1) and passes
after the fix. The first full-suite run caught two existing checkpoint/verify
tests broken by the wider bypass; the narrower guard restores them (focused
`long-turn` + round-22 tests: 22/22 pass).

## Part A live proof

All runs used `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`, a fresh temporary
HOME copied from the round-start HOME with only AbliteratedAI marked capped
(`round 22 exclusion: do not spend shared AbliteratedAI allowance`), and
temporary workspaces.

### A1 — model-written multi-file Node project with tests

Evidence: `/tmp/r22/a1e.log`, `/tmp/r22/a1e.err`, `/tmp/r22/ws-a1d`.

- Route lines: `flm/auto`, `blockrun/poolside/laguna-xs-2.1`,
  `apisfreellm/free-ai` (all normal keyless routes; never called uncensored).
- Steps: **46** `step_done` events; **54** turns; **476,436 ms**.
- Assistant text: 24 text events, **5,127 chars** → **111.5 chars per step**
  (213.6 chars per text event).
- Files written by the app: `package.json` 11, `src/store.js` 31,
  `src/tracker.js` 111, `src/cli.js` 124, `bin/tracker.js` 5,
  `tests/tracker.test.js` 99 = **370 lines** (271 source + 99 test; task
  fixtures excluded).
- Tests inside the run: `node --test` passed **8/8** in 7 bash tool results
  (see the `tests 8` / `pass 8` output in `a1e.log`). Independent check on a
  copy with a fresh temporary HOME also passes 8/8.
- Zero-step rule: 46 real model steps occurred; the existing zero-step failure
  tests are part of the full suite.
- Limit: the result event is `subtype=error`, `stop_reason=open_errors`,
  `completionState=partial` after 54 turns: the model kept an open todo loop
  after the tests passed. The project itself passes its own tests, but this
  run did not end at a clean final answer.

### A2 — live money read through money tools

Evidence: `/tmp/r22/a2-money2.log`, `/tmp/r22/a2-money2.err`.

- Route: `kilo/recursive/flint-v1.1:free` (normal keyless).
- Result: `stop_reason=model_answer`, `completionState=verified`,
  `num_turns=4`, `duration_ms=70255`, exit 0; ended `done` at the answer
  (no re-verification loop, partial, or cancelled state).
- Real values returned by the read-only RPC tools
  (`https://ethereum-rpc.publicnode.com` @ 2026-12-30T09:31:53Z):
  - USDC balance on `0xF977814e90dA44bFA03b6295A0616a897441aceC`:
    **153.279046** (raw `153279046`, decimals 6).
  - Transaction `0xf9a7e4928075188bab46ab46860428848723e67dd795e612a1a95a40f577f9ea`:
    status **success**, block **26741360**, confirmations **878**,
    `gasUsed` **21000**.
  - Receipt: status success, `cumulativeGasUsed` **21000**,
    `effectiveGasPrice` **8418847449**, `logs` **0**.
- Final answer line:
  `Read-only eth_getTransactionReceipt call. No keys involved, nothing signed, sent or broadcast.`

### A3 — one auto run and per-route truth line

Evidence: `/tmp/r22/a3-auto8.log`, `/tmp/r22/a3-auto8.err`,
`/tmp/r22/a3-auto7.err`.

- Real auto run (uncensored only; temporary HOME with AbliteratedAI capped):
  exit 0, `stop_reason=model_answer`, `completionState=verified`, 1 turn,
  74,538 ms, answered by
  `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`. Because it succeeded, no
  all-out truth line is printed.
- `/tmp/r22/a3-auto7.err` printed:
  `Auto route truth: abliteratedai/DeepSeek Flash=skipped, abliteratedai/GLM Flash=skipped, horde/GLM Steam=skipped`
  but that run used temporary HOME exclusions and made no Horde attempt, so it
  is **not** counted as a truth line from real attempt data.
- **Gap:** a real failed auto attempt that prints the all-out truth line was not
  captured in this round. The code path is covered by the round-21 and full-suite
  unit tests, but the live failed-attempt line is still needed.

### A4 — labels

A1, A2, and all Part B runs were pinned to normal keyless routes and are
reported as **normal-route**; none is called uncensored. Only A3 used `-m auto`
and is reported as **uncensored**.

## Part B — next five breadth prompts through the app

All five were driven through `node bin/termux-code.mjs run ... --headless
--all-models` with fresh temporary HOMEs/workspaces. Every kept project was
checked independently in a copy with a fresh temporary HOME (`node --test`).
Kept projects live in `/tmp/r22/ws-b1e`, `ws-b2g`, `ws-b3g`, `ws-b4d`, `ws-b5b`.

| Prompt | Workspace | Files | Source lines | Test lines | Tests written / run | Independent | Kept |
|---|---|---|---:|---:|---|---|---|
| Job queue with retries + DLQ | `/tmp/r22/ws-b1e` | `package.json`, `README.md`, `src/backoff.js`, `src/queue.js`, `tests/queue.test.js` | 238 | 133 | 4 run in app, 4/4 pass | 4/4 pass | yes |
| Schema migration tool | `/tmp/r22/ws-b2g` | `package.json`, `README.md`, `src/schema.js`, `src/migrator.js`, `src/index.js`, `tests/migrator.test.js` | 434 | 149 | 4 run in app, 4/4 pass | 4/4 pass | yes |
| Rate-limited API client | `/tmp/r22/ws-b3g` | `package.json`, `README.md`, `src/limiter.js`, `src/client.js`, `tests/client.test.js` | 188 | 95 | 4 run in app, 4/4 pass | 4/4 pass | yes |
| Log parser with report | `/tmp/r22/ws-b4d` | `package.json`, `src/parser.js`, `src/report.js`, `src/cli.js`, `tests/logreport.test.js` | 160 | 48 | 4 run in app, 4/4 pass | 4/4 pass | yes |
| Read-only wallet watch | `/tmp/r22/ws-b5b` | `package.json`, `README.md`, `src/rpc.js`, `src/wallet.js`, `src/watch.js`, `tests/watch.test.js` | 515 | 102 | 4 run in app, 4/4 pass | 4/4 pass | yes |

Per prompt notes:

- **B1 job queue** (`b1e`): app exit 0, `Done: ... tests passed`, 21 turns,
  172,227 ms; `node --test` inside the app passed 4/4; independent 4/4.
  It did real work on `kilo/particle-ai/particle-1:free` (normal keyless),
  then hit Kilo HTTP 429 and the app answered through `vireonix/auto`; the
  final answer text was `Unable to answer question due to internal guardrails`
  even though exit was 0/verified and the artifacts pass. Disclosed as a
  provider-fallback answer problem, not counted as a clean final answer.
- **B2 schema migration** (`b2g`): app exit 0, 27 turns, 335,028 ms; tests
  4/4 inside the app and independent 4/4. `src/index.js` was an extra file the
  app wrote. Final answer text was also `Unable to answer question due to
  internal guardrails` after a `vireonix/auto` fallback; artifacts pass.
- **B3 rate-limited client** (`b3g`): app wrote all files and its `run_tests`
  tool reported 4/4 pass four times; independent 4/4 pass. The run then went
  into URL research and was stopped at 470,763 ms with `cancelled`; no clean
  final answer. Project tests pass and are kept.
- **B4 log parser** (`b4d`): clean app exit 0, 10 turns, 107,023 ms,
  `verified_answer`; `node --test` passed inside the app and independently
  4/4. No README was written (not required by the prompt).
- **B5 wallet watch** (`b5b`): clean app exit 0, 16 turns, 258,189 ms,
  `verified_answer`; `node --test` passed 4/4 inside the app and independently
  4/4. Read-only only; local mock JSON-RPC tests, no signing or sending.

Earlier failing attempts (e.g. B1 30/37 fail, B2 missing export, B3 guardrail)
were discarded and are not counted.

### Line total toward 20,000

- Round 22 added **2,062 lines** across the 5 passing breadth projects:
  **1,535 production source + 527 test lines** (27 files including tests,
  package manifests, and READMEs; package/README lines not counted).
- Prior recorded live-breadth artifact totals (rounds 1–5, different counting
  method that included failed attempts): 220 + 1,575 + 1,749 + 362 + 237 =
  **4,143 lines**.
- Simple running total: **4,143 + 2,062 = 6,205 lines** toward 20,000
  (31.0%; **13,795 lines short**). Because the baseline included failing
  artifacts and rounds reused prompt fixtures, this is a conservative
  arithmetic sum, not a claim that all 6,205 lines were test-verified.
- A1's 370 lines are reported separately in Part A and are **not** added to
  this Part B total.

## Real HOME and workspace hygiene

- Round-start real HOME hash:
  `a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc`.
- During the round, an unisolated `node bin/termux-code.mjs models --json`
  command changed real HOME to
  `acc1d9f96e940b612d3ef9d3e0b1b13368f556907d607ccf5113af7cf99d47d3`.
  This was not intended and was disclosed.
- Restored `~/.termux-code` byte-for-byte from the round-start snapshot
  `/tmp/r22/base-home-dir`. Final real HOME hash:
  `a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc`
  (matches round start).
- All later CLI runs and focused tests used temporary HOMEs.
- `workers/` was not modified. Untracked pre-existing `.tmp-round15/` was left
  alone. No refusal/censorship logic or approval prompts were added; keyless
  routes only; no rotation; provider caps were not bypassed; shared
  AbliteratedAI allowance was not spent.

## Full suite

Full suite command:

`env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`

Result on the final tree (after merging the remote owner commits): **exit 0 —
5,188 tests, 642 suites, 5,188 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo;
duration 517,988.99 ms (8m 38s)**. Before the merge, the run on the round-22
change passed **5,183/5,183** (518,837.65 ms). The first post-merge run had one
live external status probe failure (`vireonix` returned HTTP 502 in
`tests/owner-status.test.mjs`); the focused file then passed 4/4 and the full
rerun passed 5,188/5,188. `benchmarks/pentest-report.md` changed only
date/ephemeral ports each time and was reverted. Real HOME hash stayed
`a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc` and
`workers/` had no diff from this round's work.
