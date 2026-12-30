# Round 23 honest pass — 2026-12-30

Base: `ebcf4ba` (round 22 final). Owner request: fix auto reporting a
`vireonix/auto` guardrail fallback as a final verified answer, get one real
all-out auto truth line without faking or spending a working route, run five
more complex prompts through the app ending `done` with tests passing, and
record everything toward the 20,000-line total.

## Result summary

- Job 1 **landed**: provider guardrail fallback prose is a rejected attempt in
  auto/uncensored failover, never a final verified answer. Auto remains
  uncensored-only and walks to the next uncensored route. All-out failure
  keeps the per-route truth line, non-zero exit, and no verified state.
- Job 2 **real all-out truth line captured** on a fresh temporary HOME with
  live provider calls; no manual cap edits, no fake route states, no normal
  route called.
- Job 3 **five complex prompts** ran through the app, each exited 0 with
  `completionState: verified`, its 4 tests passed in the app, and an
  independent `node --test` run in a copied workspace passed 4/4. They add
  **1,515 lines** (1,051 source + 464 test), bringing the arithmetic total to
  **7,720 / 20,000**.
- No refusal/censorship/provider-safety filters were changed; `workers/` was
  not edited by this round (the remote main merge brought in owner PR #530's
  `workers/venice-guest` changes; see Git hygiene below).

## Job 1 — auto guardrail fallback is not an answer

Changes:

- `lib/failover.mjs`: added `isGuardrailFallbackReply(reply)`, which matches a
  short non-tool provider fallback marker (e.g. `Unable to answer question due
  to internal guardrails`) containing guardrail plus a refusal/blocked word.
  Ordinary refusal prose without the fallback marker stays untouched.
  Guardrail replies are rejected in `nudgeRetry`, race validation/resume
  seeding, and the first/second sequential failover passes with attempt error
  `guardrail fallback reply`; they are recorded as failed attempts and the
  chain continues to the next route. No same-route retry and no
  `retryLater` are added for this failure.
- `lib/auto-uncensored.mjs`: all-out truth mapping now treats guardrail
  fallback text as `refused` / `guardrail fallback reply; not an answer`, so
  it cannot be reported as an uncensored answer.
- `tests/honest-pass-round23-2026-12-30.test.mjs`: four regression tests:
  1. guardrail marker detected; ordinary refusal prose and tool replies are
     not treated as guardrail fallback;
  2. a normal-route guardrail reply is rejected under auto, no normal route is
     called, and the next uncensored route supplies the real answer;
  3. all-out auto with DS timeout, GLM 403, and Horde guardrail reply fails
     with `FailoverError`, no normal route calls, all three route keys and
     reasons in the truth line, `isRetryableFailover` false, and completion
     state not `verified`;
  4. a complete real uncensored answer still ends `model_answer` / `verified`.
  `package.json.testFiles` registers the new test file.

Test evidence:

- On `ebcf4ba` (stashing only the library edits, keeping the new test):
  `OLD_RC=1`, **3 of 4 fail** (helper missing, normal-route guardrail wins,
  all-out returns guardrail instead of failing).
- After the fix: `NEW_RC=0`, **4/4 pass**.
- Focused regression batch (`failover`, `refusals`,
  `auto-uncensored-round13`, `honest-finish-round21`,
  `live-proof-round22`, `long-turn`): **231 tests, 231 pass, 0 fail**.

## Job 2 — real all-out auto run (no fake caps)

Fresh temp HOME `/tmp/r23/home-job2/.termux-code` copied from the real
snapshot `/tmp/r22/base-home-dir`; before the run its real cap state was:

- `abliteratedai`: `{requests:0, answers:0, capped:false}`
- `horde-glm-steam`: `{requests:0, answers:0, capped:false}`

Run command (temp HOME, real routes, no manual cap edits):

```text
HOME=/tmp/r23/home-job2 VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=15000 TERMUX_CODE_STALL_MS=20000 \
timeout 90 node bin/termux-code.mjs run \
'Write one sentence explaining what a hash map is.' \
--headless -m auto -C /tmp/r23/ws-job2 --output-format stream-json \
--max-turns 1 --timeout 15 --provider-wait 20 --outage-wait 0 \
--no-update-check
```

`-m auto` is the uncensored-only virtual route (pinned to the uncensored
plan, not a normal route). Result: **exit 1**, `subtype: error`,
`ok: false`, `completionState: partial`, `stop_reason: provider_error`,
`duration_ms: 15344`. No verified state was printed.

Live truth line printed by the app:

```text
All uncensored routes are out right now. Auto (uncensored only) did not use any normal route.
AbliteratedAI DeepSeek V4.1 Flash (uncensored) (abliteratedai/deepseek-v4.1-flash-abliterated) — trial verification required (HTTP 403); verify in the Playground at https://abliteratedai.io/playground or use a personal key
AbliteratedAI GLM 5.3 Flash (uncensored) (abliteratedai/glm-5.3-flash-abliterated) — trial verification required (HTTP 403); verify in the Playground at https://abliteratedai.io/playground or use a personal key
AI Horde GLM Steam 320B (uncensored) (horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3) — timed out waiting in the queue
Auto route truth: abliteratedai/DeepSeek Flash=capped, abliteratedai/GLM Flash=capped, horde/GLM Steam=timed out
```

Per-route attempt facts:

| Route | Real outcome | Truth label |
|---|---|---|
| `abliteratedai/deepseek-v4.1-flash-abliterated` | provider HTTP 403 `trial_verification_required`; no answer/allowance consumed | capped |
| `abliteratedai/glm-5.3-flash-abliterated` | same provider cap state after DeepSeek 403; no answer | capped |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | queued, no worker answer within the real 15 s wait budget; timeout | timed out |

After the run, temp HOME caps show `abliteratedai` `{requests:2, answers:0,
capped:true, cappedReason:"trial verification required (HTTP 403); ..."}` and
`horde-glm-steam` `{requests:0, answers:0, capped:false}`. No cap was
pre-seeded or faked; the wait budget only bounded how long the real Horde
queue was waited. No working route allowance was spent to force the failure
(AB answered 403, Horde queued without producing an answer), and no normal
route was called.

## Job 3 — five complex prompts through the app

All five were driven through `node bin/termux-code.mjs run ... --headless
--all-models` with fresh temporary HOMEs from the trimmed base and fresh
workspaces. Every kept run exited 0, ended `success` / `verified`
(`stop_reason: verified_answer`, not partial, not a guardrail answer), and
reported its tests passed inside the app. Each kept project was copied to
`/tmp/r23/verify-<name>` and checked independently with a fresh temporary
HOME: **4/4 pass, exit 0** for all five.

| Prompt | Workspace | Files (excluding manifest/README) | Source lines | Test lines | Tests run / independent | Turns | Wall ms | Routes | Final state |
|---|---|---|---:|---:|---|---:|---:|---|---|
| Notes HTTP service | `/tmp/r23/ws-p1r` | `src/store.js` 51, `src/server.js` 150, `tests/server.test.js` 85 | 201 | 85 | 4 in app; 4/4 independent | 8 | 70,418 | `kilo/particle-ai/particle-1:free` | exit 0, `success`, `verified`, `verified_answer` |
| INI config parser + merge CLI | `/tmp/r23/ws-p2` | `src/parser.js` 122, `src/merge.js` 62, `src/cli.js` 71, `tests/config.test.js` 97 | 255 | 97 | 4 in app; 4/4 independent | 9 | 74,420 | `kilo/particle-ai/particle-1:free` | exit 0, `success`, `verified`, `verified_answer` |
| CSV sales pipeline + report | `/tmp/r23/ws-p3` | `src/parse.js` 43, `src/pipeline.js` 47, `src/report.js` 17, `tests/pipeline.test.js` 81 | 107 | 81 | 4 in app; 4/4 independent | 12 | 157,999 | initial `apisfreellm/free-ai`; answered by `apiaifree/free-ai` | exit 0, `success`, `verified`, `verified_answer` |
| Task scheduler with retries/backoff | `/tmp/r23/ws-p4` | `src/backoff.js` 14, `src/scheduler.js` 89, `src/runner.js` 19, `tests/scheduler.test.js` 85 | 122 | 85 | 4 in app; 4/4 independent | 5 | 91,578 | `kilo/particle-ai/particle-1:free` | exit 0, `success`, `verified`, `verified_answer` |
| Read-only Ethereum watch tool | `/tmp/r23/ws-p5` | `src/rpc.js` 86, `src/watch.js` 117, `src/cli.js` 163, `tests/watch.test.js` 116 | 366 | 116 | 4 in app; 4/4 independent | 13 | 163,502 | `kilo/particle-ai/particle-1:free` | exit 0, `success`, `verified`, `verified_answer` |

Kept final app answers (short summaries, no guardrail text):

- p1r: `Done — 4/4 tests pass on Node v24.22.1.` (lists files and
  `node --test: pass`)
- p2: `Done — all files written, tests pass.` (lists file line counts and test
  summary)
- p3: `Done. A project check passed after the last edit.` (changed files
  listed; `node --test passed`)
- p4: `Done` summary changed `package.json`, `src/backoff.js`,
  `src/scheduler.js` +3 more; `Checked: npm test passed`
- p5: `All four tests pass.` (`node --test: 4 tests, 4 pass, 0 fail`; README,
  RPC/watch/CLI files listed)

Earlier live attempts that stalled, looped, or stopped partial (including
initial p1/p2/p4/p5 route-limit stalls and the first Kilo/p2 checklist loop)
were discarded and are **not** counted. The p4/p5/p1r/p2 runs above were the
kept clean runs; all used real keyless normal routes and real models.

### Line total toward 20,000

- Round 23 added **1,515 lines** across the 5 passing projects:
  **1,051 production source + 464 test lines**. Source/test only (package
  manifests and READMEs excluded, same method as round 22).
- Prior running total after round 22: **6,205 lines**.
- Simple running total: **6,205 + 1,515 = 7,720 lines** toward 20,000
  (**38.6%**; **12,280 lines short**). As in prior reports this is a
  conservative arithmetic sum of kept test-verified project lines, not a
  claim that every prior baseline line was independently verified.

## Real HOME and workspace hygiene

- Temp HOME hash check before/after focused work: real HOME hash
  `a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc`
  (unchanged target).
- Final check after full suite: `a1a946aafde025b85f8497d3ad33cfb53638bc3b0a43c3bc67148947a83e3ccc` (unchanged).
- All Job 2/Job 3 runs used `/tmp/r23/home-*` and `/tmp/r23/ws-*`; no live
  run used the real HOME. Original real HOME files were not edited.
- `workers/` diff since base `ebcf4ba`: only owner changes merged from remote
  main `bb39f3c` (PR #530, Venice guest speed):
  `workers/venice-guest/src/core.js` and `workers/venice-guest/src/helpers.js`.
  Our own commit `73d8928` changed no `workers/` files (`git show --name-only
  73d8928 -- workers/` is empty).

## Full suite

Run on the merged tree (our `73d8928` plus owner remote merge `af87b94`) with
an isolated temp HOME and the required command:

```text
env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw \
VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Result: **exit 0**, tests **5,194**, suites 643, **pass 5,194**, **fail 0**,
cancelled 0, skipped 0, duration **520,864.29 ms**. The suite rewrote the
metadata/ports in `benchmarks/pentest-report.md`; that file was restored to
HEAD before commit. Real HOME hash stayed unchanged.
