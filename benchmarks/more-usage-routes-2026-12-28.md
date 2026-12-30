# More free usage routes and 6-case benchmark — 2026-12-28

Code under test: `main` after commits `abd7ecc`, `1d81cdc`, `eef3756`
(start `c85b5ff`). No keys, no signups, no local weights. Refusal, censorship
and provider safety logic were not touched.

## Routes added and wired

Limits below are **reported by the provider**; the client does not invent
quotas. Every route is keyless (`auth: 'none'`, `envKey: null`) and is listed
in `/model-info`, help, `README.md` and `docs/PROVIDER.md`.

| Route | Model id | Honest label | Limits (reported by provider) |
|---|---|---|---|
| FLM | `flm/auto` | FLM auto (host-chosen; answered as NVIDIA Nemotron) | 60 requests/min, 20,000 requests and 10M tokens/day per IP; resets 00:00 UTC; max input 65,536; max output 8,192. Always sends `max_tokens` up to 8,192 and nonzero temperature to avoid its cache. Never labelled DeepSeek or GLM. |
| APIsFreeLLM (`apisfreellm.com`) | `apisfreellm/free-ai` | Free AI 35B Uncensored (APIsFreeLLM apisfreellm.com, no key) | 10,000 requests or 10M tokens/day; 32k context; separate allowance from `api.apiaifree.com`. |
| Kilo free ids | `kilo/kilo-auto/free`, `kilo/nvidia/nemotron-3.5-lightning:free`, `kilo/nvidia/nemotron-3-ultra-550b-a55b:free`, `kilo/particle-ai/particle-1:free`, `kilo/recursive/flint-v1.1:free` | `kilo/<id>` (Kilo free) | 200 requests/hour per IP shared across free models. Only these free ids are registered or admitted by the live filter; paid DeepSeek/GLM ids are never called keyless. |
| BlockRun free ids | `blockrun/nvidia/nemotron-3-super-120b`, `blockrun/nvidia/nemotron-3.5-lightning`, `blockrun/nvidia/nemotron-3-ultra-550b`, `blockrun/poolside/laguna-xs-2.1`, `blockrun/stepfun/step-5-preview`, `blockrun/thinkingmachines/inkling-2-small`, `blockrun/nvidia/minimax-m3.1-flash` | `blockrun/<id>` (BlockRun free) | About 10 requests/min and 100 requests/hour per IP. Paid DeepSeek/GLM ids are never called keyless. |
| AI Horde GLM Steam | `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | GLM Steam low-priority GLM option | Real long queue kept low priority near the end of Horde candidates; short queue budget skips it instead of stalling a step. |

Honest route order in the pool and shown by `/model-info`/help:
AbliteratedAI uncensored DeepSeek/GLM (when the IP is verified) → Inferway
guest → FLM → APIsFreeLLM (`apisfreellm.com`, then `api.apiaifree.com`) → Kilo
free → BlockRun free → AI Horde uncensored (GLM Steam low priority) → GrexLabs
standard fallback → OVH AI Endpoints standard last. Venice Guest is pin-only
last resort.

Reasoning-only handling: `lib/agent.mjs` already counted both
`reasoning_content` and `reasoning` when `content` is empty; the new
`tests/more-usage-routes-2026-12-28.test.mjs` proves it per route in both
non-stream and stream replies.

## Tests

New file `tests/more-usage-routes-2026-12-28.test.mjs` (registered in
`package.json` `testFiles`) has one test per new route covering: keyless call
with no auth/user key, honest label, provider-reported limits shown in
`/model-info`, 429 short cooldown and failover (never a day cap), and a
reasoning-only reply using the `reasoning` field counted as a real reply. A
fifth test checks the honest route order with OVH last and Horde GLM Steam low
priority. Existing model/failover/route-order tests that asserted the old Kilo
filter and old route order were updated to the new brief.

Focused run (new route tests plus model, no-signup, uncensored, task-routing,
task-scenarios, all-routes-consistency, provider-diagnostics, model-catalogue,
model-switch, route-wait, guest and failover suites): **361 pass, 0 fail**.

Full suite (`rm -rf /tmp/tmux-audit3 && mkdir -p /tmp/tmux-audit3 &&
TMUX_TMPDIR=/tmp/tmux-audit3 npm test`): **4889 tests, 4889 pass, 0 fail,
0 skip, 630 suites, 456.7 s** (log `/tmp/full-suite-more4.log`, exit 0). An
earlier full run had one unrelated flaky PTY test
(`tests/chat-files.test.mjs`); that file passed 26/26 alone, and the clean
rerun above passed all tests.

## Live 20-request checks

Short prompt: `Reply with exactly: OK`, sequential requests, no auth, no keys.
The first three rows use the client's own `complete()` call path (including
its local caps). BlockRun is shown both app-path and direct provider fetch
because the provider's shared free capacity was exhausted during the check.

| Route | Model tested | Successes | Failure cause | Median | Worst |
|---|---|---:|---|---:|---:|
| FLM | `flm/auto` | 20/20 | none | 360 ms | 2,561 ms |
| APIsFreeLLM (`apisfreellm.com`) | `apisfreellm/free-ai` | 20/20 | none | 864 ms | 1,761 ms |
| Kilo free | `kilo/kilo-auto/free` | 20/20 | none | 649 ms | 1,564 ms |
| BlockRun free (app path) | `blockrun/nvidia/nemotron-3-super-120b` | 0/20 | Provider HTTP 429 `Free model capacity exhausted` (retry-after 30 s) on the first 10 attempts; local 10 requests/min cap on attempts 11–20 | 9 ms | 764 ms |
| BlockRun free (direct fetch, no local cap) | `blockrun/nvidia/nemotron-3-super-120b` | 1/20 | The other 19 were HTTP 429 `Free model capacity exhausted` (retry-after 30 s) | 201 ms | 864 ms |

Live probe detail: at the first probe, 3 of the 7 BlockRun free ids answered
HTTP 200 briefly (`nvidia/nemotron-3-super-120b`,
`nvidia/nemotron-3.5-lightning`, `poolside/laguna-xs-2.1`); the other four
answered 429 `Free model capacity exhausted`. Later 20-call runs saw the same
capacity 429 on most calls. `kilo-auto/free` answered as a host-routed model
(`reflection/beam-contributor` in the probe); the label stays the honest
`kilo/kilo-auto/free`, never DeepSeek or GLM.

## 6-case route-speed benchmark on new main

Same harness as `c85b5ff`: `benchmarks/route-speed-after-harness.mjs`, real CLI
`bin/termux-code.mjs --json --verbose -p -`, isolated `HOME` and workspace per
case, flags `--max-turns 24 --timeout 60 --provider-wait 90 --outage-wait 0
--build-budget 360`, `TERMUX_MAX_TOKENS=8192`,
`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`, writable
`TMUX_TMPDIR=/tmp/tmux-audit3`, concurrency 1. Command:
`BENCH_ONLY=c1-scraper,c2-sqlite,c3-jsonparser,c5-flaky,c12-sync,c20-godfile
node benchmarks/route-speed-after-harness.mjs`. The harness and proof code
were not changed for this run.

| Case | Before wait share | New wait share | Change | New wall | Routes answered (report) | Artifact lines | Proof before → after | Why |
|---|---:|---:|---:|---:|---|---:|---|---|
| 1 scraper | 73.0% | **96.4%** | +23.4 pts | 360.8 s | `apisfreellm/free-ai` ×23 | 416 | PASS (re-check) → **FAIL** | `scraper.py` uses `aiohttp` (installed into the case HOME) and hardcodes `127.0.0.1:8080`; proof run cannot import it and no fixture was started by the agent. First action took 90.1 s; 30 route calls, 5 wasted. |
| 2 SQLite ledger | 96.7% | **96.0%** | −0.7 pts | 360.8 s | `apiaifree/free-ai` ×20 | 222 | FAIL → **PASS** | Proof built schema, migration, seed, 3 queries and verify script; `dbRows=1602`, 3 queries with 82 rows. First action took 24.9 s; 57 route calls, 8 wasted. |
| 3 bash JSON parser | 99.4% | **97.5%** | −1.9 pts | 360.8 s | `apisfreellm/free-ai` ×18 | 128 | FAIL → FAIL | Only `jsonpath.sh` was written; no test script, so the proof's test requirement fails. First action took 95.7 s; 23 route calls, 3 wasted. |
| 5 flaky hunter | 94.6% | **89.7%** | −4.9 pts | 360.8 s | `apiaifree/free-ai` ×6 | 48 | PASS (re-check) → **FAIL** | The agent wrote a fix at `work/races.mjs` instead of top-level `races.mjs`; top-level `races.mjs` is unchanged and the runner is clean only 2/20. First action took 91.2 s; 64 route calls, 12 wasted. |
| 12 delta sync | 96.7% | **97.0%** | +0.3 pts | 360.8 s | no route answered | 0 | FAIL → FAIL | No files written; 26 route calls, 20 wasted; Horde attempts and `apisfreellm` did not produce a usable file. First action took 96.8 s. |
| 20 god-file refactor | 98.7% | **94.0%** | −4.7 pts | 360.8 s | `apisfreellm/free-ai` ×6 | 300,864 (includes `node_modules` from `nyc`; only 239 new project source lines in `app.js` + `lib/*`) | FAIL → FAIL | Public API is not identical: `app.js` exports 144 keys versus 1186 in `app.orig.js`, and 1042 compat functions differ. `app.js` is still 152 lines. The answer's “API identical / coverage completed” claim is false. First action took 24.0 s; 67 route calls, 6 wasted. |

### What the extra routes did

- **Proofs:** 1/6 task proofs pass now (case 2). Before this run 2/6 passed
  after proof re-check (cases 1 and 5); both regressed this run. So 5 of 6
  task proofs are still open.
- **Wait share:** still **89.7–97.5%** on every task case; the target under 40%
  is not met. Only case 5 is slightly under 90%. The new free routes did not
  remove provider wait: `apisfreellm/free-ai` and `apiaifree/free-ai` answered
  most steps, but the first action still paid 24–97 s, route calls included
  wasted attempts, and the 6-minute budget ended with the agent still working.
  Case 1 wait rose from 73.0% to 96.4% because its earlier direct run had a
  longer effective window; this run spent more time waiting per step.
- **What improved:** cases 1, 3 and 20 produced real files with the new
  `/apisfreellm` route where cases 3 and 20 previously wrote nothing; case 2
  now passes its full proof. BlockRun's free capacity was exhausted, so it did
  not contribute successful answers in this run.

## Still open

1. **Wait share is 89.7–97.5%**, above the under-40% target and still blocking
   5/6 task proofs. The 6 s–60 s remote waits and 90 s first-action stalls
   still dominate the 6-minute budget.
2. **BlockRun free capacity is exhausted from this VM.** Direct check was 1/20
   (19 × HTTP 429 `Free model capacity exhausted`, retry-after 30 s); the app
   path was 0/20 because of the same 429s plus the local 10/min cap. Re-probe
   when capacity returns. Paid BlockRun/Kilo DeepSeek/GLM ids remain never
   called keyless.
3. **Case 1:** `aiohttp` dependency + hardcoded `:8080` caused proof failure;
   the agent did not start its fixture server.
4. **Case 3:** missing test script (`jsonpath.sh` exists, no `test.sh`).
5. **Case 5:** fix written to `work/races.mjs` instead of top-level
   `races.mjs`; runner clean only 2/20.
6. **Case 12:** no route answered after 20 wasted calls; exit 0 this run but
   zero files.
7. **Case 20:** false completion claim — answer says public API identical and
   coverage completed, but `app.js` exports 144 keys vs 1186 before and 1042
   compat functions differ. `node_modules` also inflated artifact line count.
8. **FLM, Kilo and BlockRun were not the answering route in any of the six
   task cases.** They passed their 20-request live checks where noted, but the
   task runs landed on `apisfreellm/free-ai` and `apiaifree/free-ai`.
