# Live proof — round 35 (2026-12-30)

Round 35 replaces the 1-token route probe with a real short coding gate,
adds `--wait-for-reset`, and reruns p1, p3, p4 and p5 with the same fixers,
150-line slices and fresh temp HOMEs. No refusal, censorship or safety filter
was touched. No keys, signup, IP/VPN or session rotation were used. The real
HOME hash was equal before and after.

**Result this round: the real-call gate passed on at least one route for every
prompt, so all four runs started slice 1. No slice reached a test; all four
stopped in slice 1 on provider errors. Counted lines: 0.** p3, p4 and p5 each
wrote `package.json` (8 attempted lines each, 24 total) with no green slice,
so the truth bar keeps counted lines at 0.

## Job 1 — gate on a real coding call

`lib/route-precheck.mjs` now gates every candidate route with one short real
coding call, not a 1-token probe:

- Fixed prompt: write a JavaScript function `sumTo(n)` that returns the sum of
  1..n, plus one `node:test` test for it; end the reply with `DONE` on its own
  line. `ROUTE_GATE_MAX_TOKENS = 200`, `ROUTE_GATE_TIMEOUT_MS = 60_000`.
- A route passes only when the reply ends with the `done` sentinel within 60s
  and has no error code. A late sentinel, a 200 reply without the sentinel, a
  thrown error, or an error object with sentinel text all fail.
- Each route prints one line: name, status, ms, sentinel yes or no. If none
  pass, the CLI prints `All routes unavailable:` with every route and its real
  status/error and exits before slice 1. A slice starts only on a route that
  passed the real-call gate. The first route that passes is seated for the run.
- Unit tests cover the fixed prompt, end-only sentinel, timeout, error code,
  missing sentinel, `All routes unavailable:` with every route, and the
  passing/selection line.

Live gate: 45 routes probed per prompt, all in parallel, 60s cap per route.

| Prompt | Routes that passed the gate (ms) | Route used for slice 1 |
|---|---|---|
| p1 | 6: `kilo/particle-ai/particle-1:free` (1696), `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` (31273), `horde/koboldcpp/gemma-4-31B-it-heretic` (12305), `horde/Qwen/Qwen3.8-Flash-Next` (8683), `horde/Qwen/Qwen4-35B-A3B` (33865), `horde/any` (11125) | `kilo/particle-ai/particle-1:free` |
| p3 | 5: `kilo/particle-ai/particle-1:free` (2112), `horde/koboldcpp/gemma-4-31B-it-heretic` (15091), `horde/Qwen/Qwen4-35B-A3B` (48912), `horde/Qwen/Qwen3.8-Flash-Next` (35833), `horde/any` (22388) | `kilo/particle-ai/particle-1:free` |
| p4 | 5: `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` (59521), `horde/koboldcpp/gemma-4-31B-it-heretic` (10333), `horde/Qwen/Qwen3.8-Flash-Next` (31013), `horde/koboldcpp/L3-8B-Stheno-v3.2` (25027), `horde/any` (16219) | `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` (59.5s, inside 60s) |
| p5 | 2: `kilo/particle-ai/particle-1:free` (1586), `horde/koboldcpp/gemma-4-31B-it-heretic` (29325) | `kilo/particle-ai/particle-1:free` |

AbliteratedAI stayed gated on both models in all four gates: HTTP 403
`trial_verification_required`, sentinel no, 285–680ms. GrexLabs returned HTTP
403 `CLOUDFLARE_CHALLENGE` (no phone IP) with sentinel no. Other common gate
results: apiaifree/flm/apisfreellm/OVH/BlockRun HTTP 429, vireonix 502, kilo
404 on `kilo-auto/free`, freeseek `FREESEEK_ENROLMENT_FAILED`, Inferway second
model 401, BlockRun and Horde routes silent at 60s or Horde queue timeouts.

### Full gate table — status · ms · sentinel per route

| Route | p1 | p3 | p4 | p5 |
|---|---|---|---|---|
| `apiaifree/free-ai` | 429 · 648ms · no | 429 · 688ms · no | 429 · 694ms · no | 429 · 717ms · no |
| `abliteratedai/deepseek-v4.1-flash-abliterated` | 403 trial_verification_required · 465ms · no | 403 trial_verification_required · 285ms · no | 403 trial_verification_required · 550ms · no | 403 trial_verification_required · 481ms · no |
| `abliteratedai/glm-5.3-flash-abliterated` | 403 trial_verification_required · 288ms · no | 403 trial_verification_required · 625ms · no | 403 trial_verification_required · 680ms · no | 403 trial_verification_required · 572ms · no |
| `grexlabs/zhipu/glm-5.3:free` | 403 CLOUDFLARE_CHALLENGE · 788ms · no | 403 CLOUDFLARE_CHALLENGE · 1001ms · no | 403 CLOUDFLARE_CHALLENGE · 1026ms · no | 403 CLOUDFLARE_CHALLENGE · 783ms · no |
| `grexlabs/deepseek/deepseek-v4:free` | 403 CLOUDFLARE_CHALLENGE · 917ms · no | 403 CLOUDFLARE_CHALLENGE · 1126ms · no | 403 CLOUDFLARE_CHALLENGE · 939ms · no | 403 CLOUDFLARE_CHALLENGE · 870ms · no |
| `grexlabs/auto:free` | 403 CLOUDFLARE_CHALLENGE · 888ms · no | 403 CLOUDFLARE_CHALLENGE · 1128ms · no | 403 CLOUDFLARE_CHALLENGE · 1002ms · no | 403 CLOUDFLARE_CHALLENGE · 795ms · no |
| `vireonix/auto` | 502 · 1665ms · no | 502 · 1766ms · no | 502 · 1278ms · no | 502 · 1925ms · no |
| `ovh/DeepSeek-V4.1-Flash-1017` | 429 · 818ms · no | 429 · 1018ms · no | 429 · 907ms · no | 429 · 711ms · no |
| `ovh/Qwen3.5-397B-A17B` | 429 · 584ms · no | 429 · 1081ms · no | 429 · 844ms · no | 429 · 694ms · no |
| `ovh/gpt-oss-120b` | 429 · 784ms · no | 429 · 1092ms · no | 429 · 925ms · no | 429 · 756ms · no |
| `ovh/Meta-Llama-3_3-70B-Instruct` | 429 · 744ms · no | 429 · 1154ms · no | 429 · 934ms · no | 429 · 1094ms · no |
| `ovh/Qwen3.5-9B` | 429 · 776ms · no | 429 · 919ms · no | 429 · 891ms · no | 429 · 869ms · no |
| `freeseek/deepseek-flash` | FREESEEK_ENROLMENT_FAILED · 345ms · no | FREESEEK_ENROLMENT_FAILED · 774ms · no | FREESEEK_ENROLMENT_FAILED · 384ms · no | FREESEEK_ENROLMENT_FAILED · 435ms · no |
| `inferway/qwen/qwen4-35b-a3b-uncensored` | 200 no sentinel · 2147ms · no | 200 no sentinel · 2451ms · no | 200 no sentinel · 2252ms · no | 200 no sentinel · 2241ms · no |
| `inferway/inferway/qwen3.8-27b-uncensored` | 401 authentication_error · 153ms · no | 401 authentication_error · 210ms · no | 401 authentication_error · 211ms · no | 401 authentication_error · 244ms · no |
| `flm/auto` | 429 · 1005ms · no | 429 · 1028ms · no | 429 · 1244ms · no | 429 · 1089ms · no |
| `apisfreellm/free-ai` | 429 · 807ms · no | 429 · 989ms · no | 429 · 3744ms · no | 429 · 2079ms · no |
| `kilo/kilo-auto/free` | 404 · 331ms · no | 200 no sentinel · 1960ms · no | 404 · 234ms · no | 404 · 553ms · no |
| `kilo/recursive/flint-v1.1:free` | 200 no sentinel · 9506ms · no | 200 no sentinel · 7315ms · no | 200 no sentinel · 7284ms · no | 200 no sentinel · 7174ms · no |
| `kilo/particle-ai/particle-1:free` | 200 · 1696ms · yes | 200 · 2112ms · yes | 200 no sentinel · 4186ms · no | 200 · 1586ms · yes |
| `kilo/nvidia/nemotron-3.5-lightning:free` | 200 no sentinel · 6557ms · no | 200 no sentinel · 7131ms · no | 200 no sentinel · 5896ms · no | 200 no sentinel · 3721ms · no |
| `blockrun/nvidia/nemotron-3-super-120b` | 429 · 484ms · no | 429 · 852ms · no | 429 · 448ms · no | 429 · 621ms · no |
| `blockrun/nvidia/nemotron-3-ultra-550b` | 429 · 461ms · no | 429 · 562ms · no | 429 · 622ms · no | 429 · 610ms · no |
| `blockrun/nvidia/nemotron-3.5-lightning` | 200 no sentinel · 3276ms · no | 429 · 933ms · no | 429 · 432ms · no | 429 · 754ms · no |
| `blockrun/poolside/laguna-xs-2.1` | 429 · 503ms · no | 429 · 593ms · no | 429 · 554ms · no | 429 · 681ms · no |
| `blockrun/stepfun/step-5-preview` | silent 60s · 60002ms · no | 429 · 584ms · no | 429 · 690ms · no | silent 60s · 60000ms · no |
| `blockrun/thinkingmachines/inkling-2-small` | 200 no sentinel · 9932ms · no | 429 · 628ms · no | 429 · 560ms · no | 429 · 690ms · no |
| `blockrun/nvidia/minimax-m3.1-flash` | silent 60s · 60002ms · no | 429 · 552ms · no | 429 · 581ms · no | silent 60s · 60001ms · no |
| `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2` | 200 · 31273ms · yes | Horde: worker koboldcpp/Qwen3.5-35B-A3B-heret · 55228ms · no | Horde queue timeout 45.4s · 45441ms · no | Horde queue timeout 50.0s · 50068ms · no |
| `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | Horde queue timeout 17.4s · 17420ms · no | Horde queue timeout 33.0s · 33020ms · no | 200 · 59521ms · yes | Horde queue timeout 51.1s · 51185ms · no |
| `horde/koboldcpp/Rocinante-X-12B` | Horde queue timeout 31.3s · 31315ms · no | silent 60s · 60001ms · no | silent 60s · 60000ms · no | silent 60s · 60001ms · no |
| `horde/koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M` | Horde queue timeout 14.9s · 14961ms · no | Horde queue timeout 23.6s · 23600ms · no | Horde queue timeout 10.4s · 10466ms · no | 429 · 25388ms · no |
| `horde/koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS` | Horde queue timeout 16.4s · 16448ms · no | Horde queue timeout 32.2s · 32209ms · no | silent 60s · 60002ms · no | Horde queue timeout 48.4s · 48443ms · no |
| `horde/koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M` | 200 no sentinel · 13710ms · no | 200 no sentinel · 24975ms · no | 200 no sentinel · 5977ms · no | 429 · 25142ms · no |
| `horde/koboldcpp/mini-magnum-12b-v1.1` | silent 60s · 60003ms · no | 429 · 25564ms · no | silent 60s · 60000ms · no | 429 · 25182ms · no |
| `horde/koboldcpp/Qwen3.5-9B-Uncensored-HauhauCS-Aggressive-Q4_K_M` | silent 60s · 60003ms · no | Horde queue timeout 21.3s · 21356ms · no | silent 60s · 60000ms · no | 429 · 25396ms · no |
| `horde/koboldcpp/gemma-4-31B-it-heretic` | 200 · 12305ms · yes | 200 · 15091ms · yes | 200 · 10333ms · yes | 200 · 29325ms · yes |
| `horde/MiMo-V2.6-Distill-Qwen-9B` | 200 no sentinel · 16485ms · no | 200 no sentinel · 46412ms · no | 200 no sentinel · 33012ms · no | 200 no sentinel · 55578ms · no |
| `horde/Qwen/Qwen3.8-Flash-Next` | 200 · 8683ms · yes | 200 · 35833ms · yes | 200 · 31013ms · yes | 429 · 25422ms · no |
| `horde/Qwen/Qwen4-35B-A3B` | 200 · 33865ms · yes | 200 · 48912ms · yes | 429 · 25497ms · no | 429 · 25278ms · no |
| `horde/koboldcpp/Llama-3-Lumimaid-8B-v0.1` | silent 60s · 60003ms · no | Horde queue timeout 31.8s · 31917ms · no | Horde queue timeout 31.0s · 31008ms · no | silent 60s · 60001ms · no |
| `horde/koboldcpp/Gemma-3-1B-it-GLM-4.7-Flash-Heretic-Uncensored-Thinking_Q8_0` | 200 no sentinel · 40108ms · no | Horde queue timeout 30.7s · 30797ms · no | Horde queue timeout 15.2s · 15283ms · no | 429 · 25391ms · no |
| `horde/koboldcpp/L3-8B-Stheno-v3.2` | silent 60s · 60004ms · no | 200 no sentinel · 41470ms · no | 200 · 25027ms · yes | 429 · 25478ms · no |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | silent 60s · 60004ms · no | 429 · 25514ms · no | silent 60s · 60000ms · no | 429 · 25332ms · no |
| `horde/any` | 200 · 11125ms · yes | 200 · 22388ms · yes | 200 · 16219ms · yes | 429 · 25264ms · no |

## Job 2 — `--wait-for-reset`

- New CLI flag `--wait-for-reset` (help text, `parseArgs`, default false).
  `lib/reset-wait.mjs` computes the next 00:00 UTC plus a random jitter from
  0 to 5 minutes, prints the reset time, jitter and wait duration, sleeps once
  for the full wait, then the CLI runs the real-call gate exactly once more.
- Example from the unit test: at 23:00 UTC with 5 min jitter, reset time is
  `2026-12-31T00:05:00.000Z` and wait is 3900s (65 min).
- The wait and the gate are outside the 1800s build wall: the slice build
  anchor (`sliceMode.startedAt` / `buildAnchorMs`) and the budget timer start
  after the gate and any wait, not before. The unit test injects sleep and
  confirms one sleep for the full wait.
- Live use: not triggered in this batch because every prompt had at least one
  route pass the real-call gate. The all-fail wait path is covered by tests,
  not by a live wait.

## Job 3 — live rerun of p1, p3, p4, p5

Command shape (fresh temp HOME and workspace per prompt, default budgets;
all four launched together with the new gate):

```
HOME=/tmp/r35live/home-pN VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
TERMUX_CODE_CALL_WAIT_MS=120000 TERMUX_CODE_STALL_MS=150000 timeout 1900 \
node bin/termux-code.mjs run "$(cat /tmp/r26b/prompt-pN.txt)" --headless \
  --all-models -m apiaifree/free-ai -C /tmp/r35live/ws/pN \
  --output-format stream-json --max-turns 40 --timeout 300 \
  --provider-wait 300 --outage-wait 0 --no-update-check
```

All four printed the gate table, `Route gate: use ...`, the 6-slice start
line (`Slices: 6 planned · per-slice budget 8m · overall wall 30m · max 150
new lines/slice`), and started slice 1/6.

| Prompt | Exit | Gate | Slice outcome | Files on disk | Test | Fixers | Repairs | Counted |
|---|---:|---|---|---|---|---:|---:|---:|
| p1 | 1 | passed: `kilo/particle-ai/particle-1:free` | slice 1/6 not counted: step 1 no answer before test; slices 2–6 not started | none | not run | 0 | 0 | 0 |
| p3 | 1 | passed: `kilo/particle-ai/particle-1:free` | slice 1/6 not counted: step 1 wrote package, step 2 stalled/no answer before test; slices 2–6 not started | `package.json` 8 lines | not run | 0 | 0 | 0 |
| p4 | 1 | passed: `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` | slice 1/6 not counted: step 1 wrote package, step 2 abliteratedai 403/no answer before test; slices 2–6 not started | `package.json` 8 lines | not run | 0 | 0 | 0 |
| p5 | 1 | passed: `kilo/particle-ai/particle-1:free` | slice 1/6 not counted: step 1 no answer before test; slices 2–6 not started | `package.json` 8 lines | not run | 0 | 0 | 0 |

What happened after the gate:

- **p1, p5:** the chosen `kilo/particle-ai/particle-1:free` passed the short
  gate, then reported cap reached on the real slice call. `flm/auto` returned
  HTTP 429 with retry-after 241s/240s; `ovh/Meta-Llama-3_3-70B-Instruct` gave
  no reply; Horde GLM Steam was queue full or cap reached; inferway routes
  reported cap reached. No file was written for p1; p5 wrote `package.json`.
- **p3, p4:** step 1 was answered by `kilo/recursive/flint-v1.1:free`, which
  wrote `package.json`; step 2 then failed (p3 stalled after 0s, then no
  answer; p4 hit AbliteratedAI HTTP 403 trial verification, GrexLabs access
  blocked, flm 429 and no reply). No test ran.
- No slice reached a test, so the deterministic fixers fired 0 times and no
  repair step ran. No loop retry was done.

The gate fixed the round 34 problem at its own level: no slice started on a
1-token-only result, and AbliteratedAI failed the gate honestly. The live
limit is now the full slice call: short gate passes did not guarantee the
same route or pool could carry the long coding turn.

### Counted and attempted lines (final-file rule)

| Prompt | File | Final lines | Counted | Counted total |
|---|---|---:|---|---|
| p1 | (none) | 0 | no | Counted lines: 0 (workspace files: 0) |
| p3 | package.json | 8 | no | Counted lines: 0 (workspace files: 8) |
| p4 | package.json | 8 | no | Counted lines: 0 (workspace files: 8) |
| p5 | package.json | 8 | no | Counted lines: 0 (workspace files: 8) |
| **Total** | | **24 attempted** | **0 counted** | **Counted lines: 0 (workspace files: 24)** |

No slice was green, so counted lines are 0. The 24 attempted workspace lines
stay separate and are never added to the counted total.

### Line total toward 20,000

- Prior total: **8,144 lines** (round 31: 7,944; round 33 corrected to 200;
  round 32 and round 34 added 0).
- Round 35 counted lines: **0** (0 green slices; 24 attempted lines separate).
- Running total based only on real final file lines: **8,144 / 20,000**
  (**40.7%**; **11,856 short**).

## Regression tests and full suite

New `tests/round35-real-route-gate-2026-12-30.test.mjs` is registered in
`package.json`: 6 tests for the fixed gate prompt and 200-token/60s constants,
end-only sentinel, timeout/error/missing-sentinel failure, gate table output
with sentinel yes/no, all-routes-unavailable output, `--wait-for-reset`
parsing and reset math, and fake-sleep wait. `tests/round34-...` and
`tests/cli-args.test.mjs` were updated for the gate output and new flag.
`node --check` passed on every edited `.js`/`.mjs` file (`lib/route-precheck.mjs`,
`lib/reset-wait.mjs`, `lib/cli-args.mjs`, `bin/termux-code.mjs`, and the
edited test files).

Full suite (fresh temp HOME `/tmp/r35full`, loopback Venice endpoint):

```
HOME=/tmp/r35full env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/r35full \
  VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
ℹ tests 5274
ℹ suites 643
ℹ pass 5274
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ duration_ms 532035.962302
```

`benchmarks/pentest-report.md` was rewritten by the suite and reverted.

## HOME hash

- Before and after: `6d3bcae66643db7005d003ff665b6d531d31bcdebf43975e6de3b8ac4055893b`
- Real HOME was not touched; all live runs and the suite used temp HOMEs
  (`/tmp/r35live/home-p1,p3,p4,p5`, `/tmp/r35full`).

## Done, partial and needs

- **Done and verified:** real-call gate replaces the 1-token probe; fixed
  sumTo/node:test/done prompt, 200 output tokens, 60s cap, sentinel required
  at end with no error code; per-route name/status/ms/sentinel line; slice 1
  starts only on a passed route; `All routes unavailable:` path with every
  route; AbliteratedAI failed the gate with HTTP 403
  `trial_verification_required` on both models; `--wait-for-reset` waits for
  next 00:00 UTC plus 0–5 min jitter, prints reset time and wait, reruns the
  gate once, and is outside the build wall; full suite green (5274 pass);
  HOME hash unchanged.
- **Partial and why:** round 35 counted 0 lines. The gate passed on 2–6 routes
  per prompt and all four runs started slice 1, but the full slice call then
  failed on 429, cap reached, queue full, 403, or silence before any test.
  p3, p4 and p5 each wrote only `package.json` (8 attempted lines each) and
  wrote no source or test, so no slice was green. Fixers fired 0 times because
  no test ran. `--wait-for-reset` was not triggered live because the gate
  always found at least one passing route.
- **Needs from jaykk99:** a keyless route that can carry a full coding call
  (or a time when the pool is not capped), or a key/phone route for the gated
  providers. The 200-token gate now filters out routes that fail even a short
  coding call, but a route can still pass the gate and hit a cap or timeout on
  the longer slice turn.
