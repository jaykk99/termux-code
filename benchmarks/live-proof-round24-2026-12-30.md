# Round 24 live proof — 2026-12-30

Base: `c822e20` (round 23 final). Owner brief:
`briefs/termux-code-round24-money-split-breadth.md`. Job 1 is **partial**
(real chain reads and real send refusal; no confirmed send), Job 2 is
**landed and live-proved**, Job 3 is **partial** (no valid test-verified
prompt kept; detailed below). All routes tried were keyless; no keys were
added, no mainnet send was made, no refusal/censorship/safety logic was
changed, and `workers/` was not touched.

## Result summary

- **Job 1 partial**: real Base Sepolia chain reads succeeded both directly
  and through the app `money` tool, including a real third-party tx status.
  The fresh testnet key had 0 wei; `testnet_send` refused at chain-read before
  broadcast (`insufficient testnet funds`), so there is **no tx hash and no
  confirmed send** and no done/verified app run. No fake pass, no simulated
  transaction, no mainnet send.
- **Job 2 landed/live-proved**: real `/split together` with two live sessions
  on one shared task, shared brief/plan/notes/file log, one shared finish
  check passed, no overlapping file writes, wall time **30.214 s**, both
  files present and independent `node --test` **2/2 pass**. Team scoping and
  write-fence fixes are in the tree with regression tests.
- **Job 3 partial**: 1 prompt reached `done/verified` exit 0 with a real
  source tree, but its test file has **0 actual test cases** (only imports),
  so it is not counted as test-verified. Other attempts stalled, looped, or
  ended with a failing test. **0 of 6 counted**, **0 of the required 1,500
  lines counted**; running total stays **7,720 / 20,000**.
- **Full suite**: exit 0, **5,201 pass, 0 fail** (5,201 tests, 643 suites,
  duration 523,839.79 ms).
- **Real HOME hash before and after**:
  `a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc`
  (unchanged, see hygiene).

## Job 1 — money lane live proof on keyless routes

New code/tests in the tree:

- `lib/testnet-tx.mjs` (491 lines): pure-JS secp256k1 + keccak, EIP-155
  legacy signing, deterministic RFC 6979, signer recovery, testnet-only send,
  receipt polling states, mainnet refusal, key-in-args refusal, `0600`
  key-file handling, never prints key material.
- `lib/money.mjs`: `money` action `testnet_send` (testnet chains only,
  keyFile mode 0600, 0.01 ETH cap, mainnet refused) and separate
  chain-read / transaction-state lines.
- `tests/testnet-send-round24-2026-12-30.test.mjs`: 4/4 pass focused
  (key/address/EIP-55, sign/recover, mainnet refusal, pending/confirmed/
  reverted/mismatch/unknown receipt states, fake-RPC send/confirm, timeout,
  reverted, insufficient funds no broadcast, secret/mainnet refusal,
  keyfile perms, key generator, separate chain-read/tx lines).

### Chain read (real, separate from tx state)

Direct live public-address read on keyless public RPC
`https://base-sepolia-rpc.publicnode.com`:

```text
0x151Fd78a6b6F842Dc5Eb168E3a32889f77A1AccE (0x151F…AccE) chainId 84532
block 78561663: balance 0 (native, 0 wei), nonce 0, gas 0.006 gwei.
Source https://base-sepolia-rpc.publicnode.com @ 2026-12-30T12:36:40.840Z.
```

This was a read-only `eth_getBalance`/`eth_getTransactionCount`/gas-price
read at the stated block/time; no keys involved, nothing signed or sent.

### Transaction status read (real, separate; not our transaction)

```text
0xd5d0ed513f698c75ca22df30dd6ed387991e06c184d2ba5e9e655f925c844a86 on
base-sepolia (chainId 84532): status success, block 78561638,
confirmations 2, gasUsed 46182,
from 0xdeaddeaddeaddeaddeaddeaddeaddeaddead0001,
to 0x4200000000000000000000000000000000000015.
Source https://base-sepolia-rpc.publicnode.com @ 2026-12-30T12:36:35.931Z.
Read-only eth_getTransactionByHash/eth_getTransactionReceipt call.
```

This proves real RPC tx-status parsing on a real mined testnet tx; it is
**not** a transaction sent by this round.

### Send attempt (real, refused before broadcast)

Generated fresh temporary testnet key file `/tmp/r24/live-testnet-key`
(mode `600`) and attempted one Base Sepolia `testnet_send` to
`0x1111111111111111111111111111111111111111`, value `0.0001 ETH`:

```text
Chain read (base-sepolia): source https://base-sepolia-rpc.publicnode.com
@ 2026-12-30T12:36:36.042Z; block 78561640; balance 0 wei; nonce 0;
gasPrice 6000000 wei; tx status not-read.
Transaction sent: none.
Testnet send not confirmed: insufficient testnet funds: balance 0 wei <
needed 100126000000000 wei (value 100000000000000 + max gas 126000000000)
```

`ok:false`, `stage:"chain-read"`, no broadcast, no tx hash. This is the
honest transaction state: **not sent / not confirmed**.

### App run through the keyless `money` tool

Headless run with keyless `apiaifree/free-ai`, fresh temp HOME
`/tmp/r24/home-money`, prompt instructing the `money` function calls. The
model actually called `money`:

- `money {action:"check_address", chain:"base-sepolia", ...}` returned at
  block **78571015**, `2026-12-30T13:07:51.029Z`: balance 0 wei, nonce 0,
  gasPrice 6000000 wei, tx status not-read.
- `money {action:"testnet_send", ...}` returned `Transaction sent: none.`
  and `Testnet send not confirmed: insufficient testnet funds: balance 0 wei
  < needed 100126000000000 wei ...`.
- After the results the model looped on unrelated `search_tools {"query":
  "money"}` calls (MCP search, not the money tool) until the outer timeout.
  Run ended **exit 124**, `subtype:error`, `completionState:not_started`,
  `ok:false`, `duration_ms:109407`, `stop_reason:cancelled`. No done/verified
  state was printed; no tx hash was claimed.

### Per-route truth lines for Job 1

| Route/step | Real outcome | State |
|---|---|---|
| Keyless Base Sepolia RPC (`publicnode`) address read | block 78561663, balance 0 wei, nonce 0, gas 0.006 gwei | chain read **succeeded** |
| Keyless Base Sepolia RPC tx-status read | real hash `0xd5d0ed…c844a86`, success, block 78561638, 2 confirmations, gasUsed 46182 | tx status **succeeded** (reference tx, not ours) |
| `money` → `testnet_send` on `base-sepolia` | fresh key balance 0 wei < needed 100126000000000 wei; refused at chain-read | send **not done**, never broadcast, **no hash** |
| App run `apiaifree/free-ai` via `money` | real `check_address` + real refusal; post-result model loop | **not done** (exit 124, partial), no fake pass |
| Public faucet attempts recorded during round-24 search | base-sepolia-faucet Vercel server wallet empty (`have 35052973046 want 148000000000`); pk910 requires Turnstile + mining; testnet.help reCAPTCHA; sepolia-faucet hCaptcha | no keyless faucet succeeded |

Owner-only blocker: to get a real **confirmed** testnet send, the owner must
fund a temporary Base Sepolia key (or unblock a keyless faucet). No mainnet
send was attempted; no real funds used.

## Job 2 — `/split together` two sessions on one shared task

Live PTY run on a fresh temp HOME `/tmp/r24/home-split`, workspace
`/tmp/r24/ws/split`, using backend `detached`, keyless routes. Prompt brief:
session 1 writes `src/math.mjs` exporting `add(a,b)` and replies
`done: src/math.mjs`; session 2 writes `tests/math.test.js` with 2
`node:test` tests importing the existing math module, runs `node --test`, and
replies `done: tests/math.test.js`.

Team state file:
`/tmp/r24/ws/split/.termux-code/splits/teams/team-mya5d36n-b64a3e/team.json`.

- Team id: `team-mya5d36n-b64a3e`
- Main session model: `apiaifree/free-ai` — label `Free AI 35B Uncensored
  (APIsFreeLLM api.apiaifree.com, no key)`
- Child session model: `apisfreellm/free-ai` — label `Free AI 35B Uncensored
  (APIsFreeLLM apisfreellm.com, no key)`
- Both underlying provider model id is `free-ai`; provider-qualified ids are
  shown above because the two keyless providers are distinct quotas/routes.
- `createdAt`: `2026-12-30T13:04:40.033Z`
- `finish.checkedAt`: `2026-12-30T13:05:10.247Z`
- **Wall time: 30.214 s**
- `finish_ok`: true; finish report: `Shared finish check passed once: ...`
  listing both sessions, their own task steps and files.

Shared state recorded:

- Brief: shared team brief from `/tmp/r24/split-prompt.txt`.
- Plan: one step per seat, each anchored to its own task text.
- Notes:
  - session 1: `done: src/math.mjs, next is tests/math.test.js`
  - session 2: `done: tests/math.test.js`
- File log (`filelog.json`):
  - `src/math.mjs` from session 1 at `2026-12-30T13:04:44.505Z`
  - `tests/math.test.js` from session 2 at `2026-12-30T13:05:06.408Z`
- Team files list: `src/math.mjs` from 1, overlap `false`;
  `tests/math.test.js` from 2, overlap `false`.

How non-overlap is known: the two writes are in distinct paths, 21.9 s
apart, each attributed to a different session/seat in both `filelog.json`
and the team `files` list with `overlap:false`; the team write fence
(verified live earlier in this round) blocks a seat from writing another
seat's file, including via bash write operators, and auto-continue is off in
team sessions so seats do not re-enter each other's paths.

Each contribution:

- Session 1: wrote `src/math.mjs` (`export function add(a,b) { return a+b; }`).
- Session 2: wrote `tests/math.test.js` (2 tests: `add(2,3)===5`, `add(-1,1)===0`).

Independent check in `/tmp/r24/ws/split`:

```text
node --test
ℹ tests 2  ℹ pass 2  ℹ fail 0  ℹ cancelled 0  ℹ skipped 0
duration_ms 87.98
```

Code/tests added for this job:

- `lib/split.mjs`: `teamTaskFor`, `teamPathOwners`, `teamPathAllowed`,
  `teamOtherOwnedPaths` (39 added lines).
- `bin/termux-code.mjs`: `activeTeamGate`, per-seat task scoping in
  `runTurn`, own-task anchor source, team write fence for file tools and
  bash writes, auto-continue disabled in team sessions (45 changed lines).
- `tests/split-together-round24-2026-12-30.test.mjs`: 3/3 pass focused
  (seat task scoping, path owners/allowed/other-owned paths, anchor
  deliverables per seat); registered in `package.json.testFiles`.

Live fixes came from real failures in earlier round-24 split attempts: child
sessions were getting the parent brief/plan and could touch the other seat's
file; seat task/anchor scoping and the path fence now prevent that. The final
live run above used those fixes and ended cleanly with exit 0.

## Job 3 — six complex build prompts through the app

Prompts were driven through `node bin/termux-code.mjs run ... --headless
--all-models` with fresh temp HOMEs under `/tmp/r24/home-*` and workspaces
`/tmp/r24/ws/j*`. Keyless routes were the only routes used. This job is
**partial**; no row is counted unless it has real test cases and a passing
independent check.

| # | Prompt/workspace | Files and real line counts | App result | Independent check | Counted? |
|---|---|---|---|---|---|
| 1 | Service lobby / URL shortener `/tmp/r24/ws/j1` | `src/store.js` 145, `src/service.js` 58, `src/router.js` 137, `src/cli.js` 120, `tests/service.test.js` 97, `README.md` 54, `package.json` 16 | initial run exit 1, `partial`, `stop_reason:provider_wait_limit`, 414,166 ms; README completion follow-up exit 0, `success`, `verified`, 65,845 ms | `node --test` reports 1 pass/0 fail, **but the test file only imports `node:test`/`assert` and defines 0 test cases** | **no** (no real tests) |
| 2 | Markdown SSG `/tmp/r24/ws/j2` | attempts wrote `package.json`, `src/markdown.js`/`src/site.mjs`, `tests/site.test.js`, README; final workspace had missing exports | repeated stalls/loops; particle fallback rewrote module without `buildSite`; no done/verified | failing import/export; not counted | **no** |
| 3 | Feature flags `/tmp/r24/ws/j3` | `package.json` 18 lines only | route stalled after package; no done | no tests | **no** |
| 4 | Dependency resolver `/tmp/r24/ws/j4` | `src/resolver.mjs` 210, `tests/resolver.test.js` 104, `README.md` 47, `package.json` 10 | initial run stalled fixing 1 failing test; finish follow-up exit 1, `partial`, 129,073 ms | test `should add nodes and edges...` failed; not passing | **no** |
| 5 | Expense ledger `/tmp/r24/ws/j5` | `src/ledger.mjs` 352, `tests/ledger.test.js` 151 (4 tests), `package.json` 12 | stalled at README step; run killed before done | independent `node --test`: 1 test fails (`23050 !== 11000`); not passing | **no** |
| 6 | Webhook queue | not started | no clean keyless route left in the session | none | **no** |

Kept Job 3 lines: **0**; required at least 1,500 new source lines plus tests
was **not met**. The 460 source lines of prompt 1 exist and its completion
follow-up ended `done/verified` exit 0, but the "tests passed" result was an
empty test file with no assertions, so counting it would be a false
test-verified claim and it is excluded.

### Line total toward 20,000

- Prior running total from round 23: **7,720 lines**.
- Round 24 Job 3 kept lines: **0**.
- Simple running total: **7,720 / 20,000** (**38.6%**; **12,280 short**).
- Separate infrastructure additions in the repository this round (not counted
  as Job 3 prompt lines): `lib/testnet-tx.mjs` **491** new source lines;
  `tests/testnet-send-round24-2026-12-30.test.mjs` **194** and
  `tests/split-together-round24-2026-12-30.test.mjs` **59** new test lines;
  120 inserted / 24 deleted lines across existing `bin/termux-code.mjs`,
  `lib/money.mjs`, `lib/split.mjs`, `package.json`.

## Full suite

Run with an isolated temp HOME copy (`/tmp/r24/home-suite`) so the real HOME
could not be modified, on the working tree with all round-24 changes:

```text
HOME=/tmp/r24/home-suite env -u TMUX -u TMUX_PANE \
TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Result: **exit 0**, tests **5,201**, suites **643**, **pass 5,201**,
**fail 0**, cancelled 0, skipped 0, todo 0, duration **523,839.79 ms**
(8 m 44 s). This is +7 tests over round 23's 5,194 (4 testnet-send + 3
split-together tests). The suite rewrote metadata/ports in
`benchmarks/pentest-report.md`; that file was restored to HEAD before
commit. Real HOME hash stayed unchanged.

Focused checks earlier this round:

- `tests/testnet-send-round24-2026-12-30.test.mjs`: 4/4 pass.
- `tests/split-together-round24-2026-12-30.test.mjs`: 3/3 pass.
- `node --check bin/termux-code.mjs`: pass.
- `/tmp/r24/ws/split` independent `node --test`: 2/2 pass.

## Real HOME and workspace hygiene

- Real HOME hash before round 24:
  `a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc`.
- Real HOME hash after full suite:
  `a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc`
  (unchanged).
- All live runs used temp HOMEs `/tmp/r24/home-*` copied from
  `/tmp/r22/min-base`; no live run used the real HOME.
- `workers/` was not touched. No refusal/censorship/safety logic was added
  or changed. `benchmarks/pentest-report.md` suite side effects were
  reverted. Untracked `.tmp-round15/` was left untouched and not committed.
- No keys or secret values were written to the repo or printed; the temporary
  testnet key file lives only under `/tmp/r24/live-testnet-key` with mode
  `0600`.

## What is partial and why / owner-only blockers

- **Job 1 send is partial**: real chain reads and tx-status read succeeded,
  but `testnet_send` cannot broadcast from an unfunded fresh Base Sepolia key
  (0 wei) and no keyless faucet worked. Only the owner can unblock a real
  confirmed testnet send by funding a temporary testnet key or providing a
  working faucet path. No mainnet send was made and no fake tx was reported.
- **Job 3 is partial**: 0 of 6 prompts produced a kept test-verified result;
  keyless routes (`apiaifree/free-ai`, `apisfreellm/free-ai`, `flm/auto`
  fallback, Kilo particle/flint) stalled, looped, or returned broken/failing
  code after long waits. One prompt's completion run showed `done/verified`
  but its test file had no real tests, so it was excluded. Retry is needed
  when the keyless routes answer reliably; no keyless key was added.
- **Job 2 landed**: live proof and regression tests are in the tree.
