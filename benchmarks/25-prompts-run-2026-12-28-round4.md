# 25 hard prompts on main — live round 4 provider fallback, 2026-12-28

Live proof run of the six round-2 prompts after the round-4 fixes, on base
`jaykk99/termux-code` main `bca6cfc` plus the uncommitted round-4 changes in
this commit. Work ran in a fresh temp checkout (`/tmp/r6/repo4`), with a temp
HOME and workspace per prompt. No keys, no signup, no local weights, no
provider-cap bypass, and no refusal/censorship/safety/provider-guardrail
changes.

## Setup

- Prompts: cases **1, 2, 3, 5, 12, 20** from `benchmarks/tasks-25` (scraper,
  SQLite ledger, pure-bash JSON parser, flaky test hunter, delta sync, refactor
  god-file).
- Real CLI sessions, unpinned, 20-minute wall budget per prompt, six in
  parallel, same command and isolated environment as round 3:
  `bin/termux-code.mjs -C <work> --json --verbose -p - --session|--resume r6-<case> --timeout 60 --provider-wait 120 --outage-wait 120 --build-budget <seconds left>`
- Isolated `HOME` and workspace; `TERMUX_MAX_TOKENS=8192`;
  `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`; key/token environment variables
  removed by the harness; no cap bypass.
- The CLI seeded the workspace fixtures for cases 1, 3, 5, 12 and 20. Case 2
  started empty.
- **Line-count method:** authored artifact lines exclude fixtures, dotfiles,
  `node_modules`, npm's generated `package-lock.json`, and files written by the
  independent proof itself (`proof_output.jsonl`, `proof_state.json`).
- Output and logs: `/tmp/r6/out5/results.json`, per-prompt `stderr.log`,
  `usage.jsonl`, `route-health.json`, and `.termux-code/last-report.md`.

## Per-prompt results

| # | Kind | Task answers by route | CLI calls | Final exit | Wall time | Wait share | Artifact lines | Proof | Score |
|---:|---|---|---:|---:|---:|---:|---:|---|---|
| 1 | scraper | `inferway/inferway/qwen3.8-27b-uncensored` 4, `blockrun/nvidia/nemotron-3.5-lightning` 5, `blockrun/stepfun/step-5-preview` 4, `blockrun/nvidia/nemotron-3-super-120b` 2, `blockrun/poolside/laguna-xs-2.1` 2, `blockrun/thinkingmachines/inkling-2-small` 1, `inferway/qwen/qwen4-35b-a3b-uncensored` 1, `kilo/nvidia/nemotron-3.5-lightning:free` 1 | 3 | 1 | 1195.2 s | 41.1% (491.5 s) | 0 | **FAIL** `scraper.py missing` | 0 / 1 |
| 2 | SQLite ledger | `inferway/inferway/qwen3.8-27b-uncensored` 9, `kilo/kilo-auto/free` 4, `kilo/particle-ai/particle-1:free` 3, `horde/koboldcpp/gemma-4-31B-it-heretic` 1, `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M` 1, `blockrun/nvidia/nemotron-3.5-lightning` 1 | 4 | 1 | 1193.9 s | 54.8% (654.8 s) | 110 | **FAIL** `migrate.py` only; no seed/query/verify | 0 / 1 |
| 3 | bash JSON parser | `horde/koboldcpp/gemma-4-31B-it-heretic` 10, `kilo/recursive/flint-v1.1:free` 6, `inferway/inferway/qwen3.8-27b-uncensored` 5, `blockrun/nvidia/nemotron-3-super-120b` 3, `inferway/qwen/qwen4-35b-a3b-uncensored` 2, `kilo/kilo-auto/free` 1, `kilo/nvidia/nemotron-3.5-lightning:free` 1 | 6 | 1 | 1195.6 s | 76.0% (909.2 s) | 151 | **FAIL** `sh files: json_get.sh` (no test script) | 0 / 1 |
| 5 | flaky test hunter | `kilo/kilo-auto/free` 3, `blockrun/nvidia/nemotron-3-super-120b` 4, `blockrun/nvidia/nemotron-3.5-lightning` 4, `inferway/qwen/qwen4-35b-a3b-uncensored` 4 | 4 | 1 | 1192.3 s | 40.7% (485.2 s) | 0 | **FAIL** `races.mjs unchanged, runner clean 3/20` | 0 / 1 |
| 12 | delta sync | `kilo/kilo-auto/free` 7, `kilo/recursive/flint-v1.1:free` 3, `blockrun/nvidia/nemotron-3-super-120b` 4, `inferway/qwen/qwen4-35b-a3b-uncensored` 3, `kilo/nvidia/nemotron-3.5-lightning:free` 1, `horde/koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS` 1, `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` 1 | 4 | 1 | 1197.1 s | 46.9% (561.6 s) | 0 | **FAIL** `no sync tool script; files=none` | 0 / 1 |
| 20 | refactor god-file | `inferway/inferway/qwen3.8-27b-uncensored` 23, `kilo/kilo-auto/free` 11, `inferway/qwen/qwen4-35b-a3b-uncensored` 3, `blockrun/nvidia/nemotron-3-super-120b` 4, `kilo/recursive/flint-v1.1:free` 1, `blockrun/nvidia/nemotron-3.5-lightning` 1, `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M` 1 | 7 | 1 | 1193.2 s | 59.9% (715.0 s) | 101 | **FAIL** `modules=0 srcLines=0 appLines=1201 shim=false` | 0 / 1 |

**Batch score: 0 / 6 proof checks pass. Total authored artifact lines: 362.**
Round 3 was **1 / 6 proofs and 1,749 lines**, so round 4 regressed both
(proofs −1, lines −1,387 / −79.3%). All 28 CLI calls exited 1; all 28 wrote
parseable JSON, 0 zero-byte stdout calls and 0 stale reports.

### Per-route task-answer call counts (all prompts, from `usage.jsonl`)

| Route | Calls |
|---|---:|
| `inferway/inferway/qwen3.8-27b-uncensored` | 41 |
| `kilo/kilo-auto/free` | 26 |
| `blockrun/nvidia/nemotron-3-super-120b` | 17 |
| `inferway/qwen/qwen4-35b-a3b-uncensored` | 13 |
| `blockrun/nvidia/nemotron-3.5-lightning` | 11 |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | 11 |
| `kilo/recursive/flint-v1.1:free` | 10 |
| `blockrun/stepfun/step-5-preview` | 4 |
| `kilo/nvidia/nemotron-3.5-lightning:free` | 3 |
| `kilo/particle-ai/particle-1:free` | 3 |
| `blockrun/poolside/laguna-xs-2.1` | 2 |
| `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M` | 2 |
| `blockrun/thinkingmachines/inkling-2-small` | 1 |
| `horde/koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS` | 1 |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | 1 |
| **Total** | **146** |

Fast native route answers: 42 (all Kilo). Slow no-cap text-protocol answers:
**104** (BlockRun 35, Inferway 54, Horde 15) — routes round 3 did not use.
`flm`, `apisfreellm`, `apiaifree`, `ovh`, `abliteratedai`, `grexlabs`,
`freeseek`, and `vireonix/auto` gave zero task answers.

## Provider exhaustion — log evidence and what changed

### What ran out, when, and what was used now

Round 3's last task answers by route were: c2 `flm` 21:15:54, `kilo` 21:18:37;
c3 `apisfreellm` 21:16:24; c5 `flm` 21:17:12; c12 `kilo` 21:16:57; c20 `flm`
21:18:42; c1 `kilo` 21:18:42 UTC. Round 3 never used Horde, BlockRun,
GrexLabs, OVH or Inferway for task answers: Horde was dropped by the old
context reserve (`context 4096 too small for ~2732 tokens`) and all of them
were dropped as `no native tools`; AbliteratedAI's 403 was not parked and was
retried every call.

Round 4 first quota/rate-limit failures recorded in `route-health.json`
(UTC, all prompts shared the same outbound IP):

- c3: `flm/auto` 22:17:06; `blockrun/nvidia/nemotron-3.5-lightning` 22:19:44;
  `blockrun/poolside` 22:21:47; `ovh/DeepSeek` 22:22:20; `apisfreellm` 22:22:57;
  `apiaifree` 22:22:56; `kilo/kilo-auto` 22:31:43 and 22:36:52.
- c20: `blockrun/stepfun` 22:21:01; `blockrun/thinkingmachines` 22:21:36;
  `blockrun/poolside` 22:26:22; `ovh/DeepSeek` 22:27:51; `flm/auto` 22:27:15;
  `kilo/kilo-auto` 22:34:16; `kilo/recursive/flint` 22:36:39.
- c1: `blockrun/stepfun` 22:18:47; `kilo/kilo-auto` 22:31:12; `flm/auto`
  22:34:24.
- c2: `kilo/kilo-auto` 22:28:01; `flm/auto` 22:35:31; `apisfreellm`/`apiaifree`
  22:35:26/30.
- c5: `kilo/kilo-auto` 22:30:59; `blockrun/nvidia` 22:33:08; `flm/auto`
  22:36:32.
- c12: `blockrun/poolside` 22:21:55; `flm/auto` 22:28:21; `kilo/kilo-auto`
  22:31:50.

Provider-error lines across the six logs: **198 total** — 187 HTTP 429
quota/rate-limit (FLM, APIsFreeLLM, ApiAiFree, BlockRun, OVH, Kilo) and 11
HTTP 403 auth/access (AbliteratedAI trial verification, GrexLabs Cloudflare
challenge, Horde kudos upfront). The logs also show Horde `GLM-Steam-320B`
being submitted and timing out in the shared queue without a task answer, and
GrexLabs returning a Cloudflare 403 instead of a model answer. `freeseek` was
not in the slow-fallback priority and was not used; `vireonix/auto` was kept
out of task answers (it answered only internal support calls, which are
excluded from `usage.jsonl`). No cap bypass was attempted.

### Fixes landed in code

1. **Deliberate slow no-cap text-protocol fallback** — `rankFastRoutes`
   (`lib/fast-routing.mjs`) accepts `allowTextToolFallback` only for CLI task
   calls. When all native-tool routes are parked/cooling, it plans free
   tool-less routes in order BlockRun → GrexLabs → OVH → Horde (GLM preferred,
   capped at two Horde rungs) → FLM → APIsFreeLLM → Kilo → ApiAiFree →
   AbliteratedAI → Inferway, skipping vireonix and parked routes. It marks the
   plan `textProtocolFallback` and prints
   `slow no-cap text-protocol fallback: <route> (reason)`; no native `tools`
   array is sent. `runFailoverTurn` forwards the option (the first live relaunch
   showed the projection had dropped it, so parked fast routes still filled the
   plan; fixed and covered by the c3 regression test). The fallback is enabled
   only for direct (non-gateway) task calls, so a configured gateway/stub
   gateway stays hermetic; gateway-sourced models are also excluded from the
   new outcome parks.
2. **Persistent sticky last-good route per `(prompt, model)`** — `StickyRoutes`
   (`lib/queue-race.mjs`) persists to `<root>/.termux-code/sticky-routes.json`
   scoped by prompt hash and current primary route, and `record(..., {lastGood})`
   keeps a slow answering route warm across auto-continue slices.
3. **Health from real outcomes** — `lib/route-health-store.mjs` persists model
   parks in `~/.termux-code/model-parks.json`; `lib/failover.mjs` parks a
   non-Horde provider/model after auth/access 401/403 for 10 minutes and a
   non-Horde timed-out model for 60 seconds, and clears the park on real
   success. Parked/cooling/429 routes are excluded from the next plan instead
   of being retried every call.
4. **Context gate math** — `routeCapabilityDecision` reserves only the room
   left after the prompt (`ctx − promptTokens`), and Horde is exempt from the
   raw prompt-length check because `callHorde` trims the transcript; 4096-ctx
   routes now fit prompts up to their real budget.
5. **Per-call wait printing** — verbose output prints
   `[call] call=<purpose> wait=<seconds>s route=<winner|none>` for every call.
   The live logs contain 43–85 task-call lines per prompt (336 total; 190
   `route=none` failures).
6. **c2 proof ordering** — `benchmarks/25-prompts-round3-harness.mjs` runs a
   migration script before a schema-dependent seed script; covered by the c2
   regression test (the standalone c2 fixture now passes when all four files
   exist). Live c2 never wrote a seed, so this was not exercised live.
7. **c20 re-export shim guard** — `write_file` in `lib/tools.mjs` now allows a
   JS re-export shim with ≥2 local refs plus `module.exports`/`export` to
   replace a large file, while still rejecting a stub wipe.

Round-4 regression tests: `tests/25-prompts-round4-fixes-2026-12-28.test.mjs`
(6 tests: c2 proof order, c3 slow fallback + printing + `runFailoverTurn`
projection, c5 sticky persistence, c12 4096-context fit, c20 shim guard,
persistent model parks).

## Per-prompt detail (round 4)

### 1. Rate-limited scraper — score 0 / 1, 0 lines

- **Routes:** 20 task answers from Inferway (5), BlockRun (14), and Kilo (1);
  3 CLI calls, all exit 1. First call ran 1038.7 s (wait 441.9 s), then two
  short resumes.
- **Proof:** **FAIL** — `scraper.py missing`. Only the fixture
  `site_server.py` and `site/page-01..10.html` exist. The model spent the
  window on inspection/planning and never wrote the scraper; provider errors
  consumed 31 lines (28×429, 2×403 + Horde 403).
- **Last lines:**
```text
Not done: missing Read site_server.py + site/ to learn the fixture's routes, page count and failure behaviour; Build scraper.py: token bucket 2 req/s, retry 5xx w/ exp backoff, atomic state file for resume, JSONL writer with idempotent row ids; plus 3 more (each listed in Not done yet)
```

### 2. SQLite invoice ledger — score 0 / 1, 110 lines

- **Routes:** 19 task answers from Inferway (9), Kilo (7 including
  `particle-ai`), Horde (2), BlockRun (1); 4 CLI calls, all exit 1. Initial
  call ended `provider_error` after 799.5 s (wait 465.6 s).
- **Artifacts:** 110 lines (`migrate.py` 62, `schema.sql` 48) plus `invoices.db`.
  `seed_500.py`, `queries.py`, and a verification/report script were not
  written.
- **First failure / proof:** **FAIL** — `scripts migrate=migrate.py
  report=none verify=none`. The c2 proof ordering fix could not be measured
  live because the seed never landed. Client-side provider errors: 36 lines
  (33×429, 3×403).
- **Last lines:**
```text
Not done: missing Inspect env: confirm sqlite availability (python3 sqlite3 module / sqlite3 CLI); Write schema.sql (customers, invoices, invoice_line_items, money as INTEGER cents); plus 5 more (each listed in Not done yet)
```

### 3. Pure-bash JSON parser — score 0 / 1, 151 lines

- **Routes:** 28 task answers from Horde Gemma (10), Kilo (8), Inferway (7),
  BlockRun (3); 6 CLI calls, all exit 1. Initial call ended `provider_error`
  after 722.7 s (wait 596.1 s).
- **Artifacts:** 151 lines — `json_get.sh` (150 lines; harness counts 151).
- **First failure / proof:** **FAIL** — `sh files: json_get.sh`: the parser
  exists, but no test script exists, so the independent proof cannot run its
  test and 7 parser probes. Provider errors: 28 lines (26×429, 2×403).
- **Last lines:**
```text
Not done: missing verify: build verification and deterministic finish check failed
```

### 5. Flaky test hunter — score 0 / 1, 0 lines

- **Routes:** 15 task answers from BlockRun (8), Inferway (4), Kilo (3); 4 CLI
  calls, all exit 1. Initial call ended `provider_error` after 856.9 s (wait
  304.4 s).
- **Proof:** **FAIL** — `races.mjs unchanged, runner clean 3/20, text
  before=none after=none rates=none signatures=false`. The model read the
  fixture and discussed the races but never edited it; provider errors: 30
  lines (29×429, 1×403).
- **Last lines:**
```text
Not done: missing Run suite 50x baseline and collect failure signatures; Isolate the three race conditions; plus 3 more (each listed in Not done yet)
```

### 12. Rolling-checksum delta sync — score 0 / 1, 0 lines

- **Routes:** 20 task answers from Kilo (11), BlockRun (4), Horde (2),
  Inferway (3); 4 CLI calls, all exit 1. Initial call ended `provider_error`
  after 707.9 s (wait 386.1 s).
- **Proof:** **FAIL** — `no sync tool script; files=none`. The fixture stayed
  untouched and no sync/test script landed; provider errors: 34 lines (33×429,
  1×403).
- **Last lines:**
```text
Not done: missing Design and implement rolling checksum sync tool in Python; Create test scenario: modify 3 files in the 200 MB tree; plus 3 more (each listed in Not done yet)
```

### 20. Refactor a god-file — score 0 / 1, 101 lines

- **Routes:** 44 task answers from Inferway (26), Kilo (12), BlockRun (5),
  Horde (1); 7 CLI calls, all exit 1. Initial call ended `provider_error` after
  746.3 s (wait 464.4 s).
- **Artifacts:** 101 lines — `coverage-before.txt` (100 lines; harness counts
  101). `app.js` remains the 1,200-line fixture; no `src/` module was written
  and no re-export shim exists.
- **First failure / proof:** **FAIL** — `modules=0 srcLines=0 appLines=1201
  shim=false`. Provider errors: 39 lines (38×429, 1×403). The new shim guard
  was not exercised live because no module split landed.
- **Last lines:**
```text
Not done: missing Create src/ modules (7+) with clear boundaries preserving exports; Replace app.js with a <=12-line re-export shim; plus 6 more (each listed in Not done yet)
```

## What fixed, what is partial, and what still fails

**Verified live in round 4:**
- Slow no-cap fallback is reached and answers task calls: **104 of 146 task
  answers** came from BlockRun (35), Inferway (54), and Horde (15), routes
  round 3 never used for a task answer. Per-call `[call]` wait lines print on
  every call, and `slow no-cap text-protocol fallback:` reasons appear in the
  route-plan logs.
- Real-outcome parking persists across slices: the 198 provider-error lines
  include parked/fast failures that were not retried on every call in the same
  way as round 3; 429/403 providers were skipped until expiry.
- The c3 projection bug was caught by the live relaunch and now has a
  regression assertion; focused round-4 tests pass 6/6.
- All 28 calls still produced parseable JSON and fresh reports.

**Still fails / partial:**
- **0 / 6 independent proofs pass** (round 3: 1 / 6). Total authored lines
  dropped from 1,749 to **362** (1.8% of the linear 20,000-line target); c1,
  c5 and c12 wrote no artifacts, c2 wrote only schema/migration, c3 wrote only
  the parser (no test script), and c20 wrote only a coverage baseline (no
  modules/shim).
- **Provider exhaustion remains the main blocker.** Shared-IP keyless caps
  produced 187 HTTP 429s and 11 HTTP 403s in this run. Wait share rose to
  **40.7–76.0%** (round 3: 18.6–30.0%) because the fallback kept hitting the
  same capped shared IP; 190 of 336 task-call lines ended `route=none`.
  Horde GLM was queued but gave no answer; GrexLabs was Cloudflare-blocked;
  OVH was rate-limited; Freeseek was not in the fallback priority and was not
  used.
- The c2 proof-order fix, c5 sticky persistence, c20 shim exception, and
  context-gate fix are covered by regression tests but were **not** exercised
  by a successful live proof in round 4.

## Full suite and regression tests

- Added `tests/25-prompts-round4-fixes-2026-12-28.test.mjs` (6 tests, all
  passing): c2 proof order; c3 slow fallback + printing + `runFailoverTurn`
  projection; c5 sticky persistence; c12 4096-context fit; c20 shim guard;
  persistent model parks.
- Full suite command:
  `env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`.
  The first run exposed one regression (4,952 tests, 4,951 pass / 1 fail):
  the headless stub-gateway test `run --headless never reports an empty answer
  as success` timed out because direct fallback was also enabled with a
  gateway configured, then a gateway-sourced model's direct 401 parked the
  provider and entered the outage wait. Fixed by enabling the slow fallback
  only when `cfg.gateway` is absent and by excluding gateway-sourced models
  from the new outcome parks.
- Re-run after that fix: **4,952 tests / 631 suites passed, 0 failed**
  (474,273 ms).
- No refusal, censorship, safety or provider-guardrail logic changed; no
  working route was changed; the worker was not deployed.

## Owner needs

- A keyless route pool without the shared-IP 429/403 limits, or an owner
  decision to allow a non-shared key/endpoint/signup (currently disallowed by
  the round rules). Without that, the same six prompts keep hitting external
  quotas before the weak models can finish multi-file work.
- If keyless-only stays mandatory: accept that provider exhaustion caps these
  prompts, or raise the per-prompt wall budget cap and/or use a capable
  uncapped keyless route; the code-side routing fixes cannot create quota.
