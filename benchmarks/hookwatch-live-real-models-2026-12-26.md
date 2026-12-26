# HookWatch 100k live benchmark on three real keyless models (2026-12-26)

Continuing from `audit-route-wait` on main `6dfe168` (local main had no newer
remote commit at start; remote main advanced to `78d54fe` while the live runs
were running, and that main was merged after the runs with no conflict in the
code changes or test list). No keys, no signup, no y/N gates, no proxy or IP
tricks, and no refusal, censorship or safety logic changed.

## Command and prompt

Exact command used for every run, one model at a time:

```sh
HOOKWATCH_CHILD_TIMEOUT_MS=1800000 HOOKWATCH_PROVIDER_WAIT=900 HOOKWATCH_TIMEOUT=300 HOOKWATCH_OUTAGE_WAIT=120 HOOKWATCH_BUILD_BUDGET=3000 node benchmarks/run-hookwatch-live.mjs --only <model>
```

Prompt: `benchmarks/big-prompts/hookwatch.txt` (100,760 chars, SHA-256
`e3eb7af0ed4accf7de854dc047c0763e00a7f4675976613e35b189261fdc5e58`).
The runner checked the Venice guest only with GET (HTTP 200, old build, no
POST and no cap spent). Child environments had all API keys removed.

Models run (real, keyless, one at a time):

1. `inferway/qwen/qwen4-35b-a3b-uncensored`
2. `horde/lmstudio/devstral-small-2-24b-instruct-2512`
3. `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`

"Core" is `coreHit/coreTotal` from the runner (`1/11` and `1/14` below).
Full checks add the three `CANARY_REQ` deliverable flags to the 11 core checks.
Canary quotes are the four exact `CANARY_REQ_01..04` lines checked by
`quotes.expected/found`: all runs found `0/4`. Every run is `PARTIAL`, exit 1;
none passed a check I did not see.

## Before and after per model

| Model | Sample | Result | Core | Full | Canary | Total time | Exact first failure with log line |
|---|---|---|---:|---:|---:|---:|---|
| `inferway/qwen/qwen4-35b-a3b-uncensored` | before | PARTIAL, exit 1, `provider_error` | 1/11 | 1/14 | 0/4 | 255.966s | stderr line 39: `[chain] unlabelled route: empty reply · 45.1s — trying the next route` |
| `inferway/qwen/qwen4-35b-a3b-uncensored` | after | PARTIAL, exit 1, `repeated_failures` | 1/11 | 1/14 | 0/4 | 1348.814s | stderr line 2: `[provider] provider unavailable (horde): no answer after 21s — this is a provider or route problem, not a code defect. Detail: category=provider_unavailable code=PROVIDER_UNAVAILABLE route=horde` |
| `horde/lmstudio/devstral-small-2-24b-instruct-2512` | before | PARTIAL, exit 1, `loop_detected` | 1/11 | 1/14 | 0/4 | 1236.046s | stderr line 12: `[chain] horde: unclassified error · 15.3s — trying the next route` |
| `horde/lmstudio/devstral-small-2-24b-instruct-2512` | after | PARTIAL, exit 1, `repeated_failures` | 1/11 | 1/14 | 0/4 | 1506.831s | stderr line 4: `[chain] horde: unclassified error · 5.3s — trying the next route` |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | before | PARTIAL, exit 1, `loop_detected` | 1/11 | 1/14 | 0/4 | 1721.732s | stderr line 2: `[chain] horde: unclassified error · 5.3s — trying the next route` |
| `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | after | PARTIAL, exit 1, `repeated_failures` | 1/11 | 1/14 | 0/4 | 1242.196s | stderr line 6: `[chain] horde: unclassified error · 30.2s — trying the next route` |

First failed deliverable check in every before and after run: only
`hookwatch/ folder` is present; `hookwatch/server.mjs`
(`server / POST /hook/:source`) is missing. First missing-deliverable log line:

- before qwen line 152, devstral line 228, GLM line 233:
  `[finish-check] Check passed but deterministic deliverable check failed (Missing deliverable hookwatch/server.mjs is missing in the workspace root. Next: write_file {"path":"hookwatch/server.mjs","content":"<complete ESM script>"} and then run it if the contract names a run step.); not concluding verified.`
- after qwen line 252, devstral line 81, GLM line 202: the same
  `Missing deliverable hookwatch/server.mjs` line.

First repeated-read failure in the before runs:

- devstral line 106: `[looping] Looping: read_spec_section ran 3 times with nothing changed between runs; skipping that approach and trying the next part a different way. (loop 2 this turn)`
- GLM line 113: the same `[looping] Looping: read_spec_section ran 3 times ... (loop 2 this turn)` line.

Route trace and file writes (all six runs wrote only `hookwatch/package.json`):

- qwen before: pinned `inferway/qwen/qwen4-35b-a3b-uncensored` returned
  `empty reply`, then `stalled · 90.0s`, then the pinned model was parked and
  the run stopped with `provider_error`; no fallback route served a step.
- qwen after: routes used were `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2 x2`,
  `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B x27`, `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 x5`,
  `horde/Qwen/Qwen4-35B-A3B x3`; the parked pin no longer stopped the task.
  `SECTION_ALREADY_READ: section S03 was already read 33 times` appears in the
  final report; all 72 tool results did no file work after `package.json`.
- devstral after: GLM queue congests, G4-MeroMero parks; the held S03 note
  fires at stderr line 8 `[prompt-guard] Held prompt path/section access (13/2)`,
  the one-step write redirect fires at line 12 `[prompt-guard] Giving the model one step to write the current deliverable.`,
  then line 14 is `[looping] Looping: read_spec_section ran 3 times ... (loop 1 this turn)`.
  The model still did not call `write_file` for `server.mjs`.
- GLM after: held note at line 28 `[prompt-guard] Held prompt path/section access (3/2)`,
  write redirect at line 132 `[prompt-guard] Giving the model one step to write the current deliverable.`,
  then line 169 `[looping] ... (loop 2 this turn)`. The model still did not
  write `server.mjs`.

## Fixes

1. **Forward failover flags through `runFailoverTurn`** — `bin/termux-code.mjs`.
   `runFailoverTurn()` called `completeWithFailover` without
   `pinSilentFallback` and `bigPromptFastFallback`, so a parked or silent pin
   stopped instead of moving to the next working uncensored route. It now
   forwards both flags. Live evidence above: qwen after used four fallback
   routes after the pin failed; qwen before stopped at the parked pin.
2. **Hold repeated `read_spec_section` reads and keep the count across
   auto-continue slices** — `lib/prompt-path-guard.mjs`, `bin/termux-code.mjs`.
   A section read more than twice returns `SECTION_ALREADY_READ` instead of
   more spec text. Counts are carried in `agent._promptSectionReadCounts` so an
   auto-continue slice does not reset them, and the turn gets one write
   redirect step before the repeated-call stop. The redirect fired live for
   devstral and GLM, but neither model wrote `server.mjs`.

Regression tests: `tests/audit-hookwatch-live.test.mjs` (3 tests, added to the
`package.json` test list after `audit-route-wait`):

- `runFailoverTurn` forwards `pinSilentFallback` so a parked pin moves to the next route.
- `PromptPathGuard` holds repeated `read_spec_section` calls for the same section.
- `PromptPathGuard` keeps section read counts across auto-continue slices.

Focused test result: `node --test tests/audit-hookwatch-live.test.mjs` — 3 pass, 0 fail.

## Full suite

Full suite command: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`.

- On the changed tree before merging newer remote main: exit 0, **4,619 tests, 4,619 pass, 0 fail, 618 suites** (439.1s).
- On the final merged tree with remote main `78d54fe`: exit 0, **4,644 tests, 4,644 pass, 0 fail, 618 suites** (485.5s).

## What still fails and why

All three real models fail the same first deliverable regardless of the fixes:
they write `hookwatch/package.json` (the first plan step) and never write
`hookwatch/server.mjs` (step 2), so `server / POST /hook/:source` fails, and
all later deliverables, tests, smoke test and all four exact canaries remain
missing. Core `1/11`, full `1/14`, canary quotes `0/4` in every sample.

The runs expose three real causes:

- The selected Horde seats and fallback seats are often busy or queue-timeout;
  the live route trace shows many `unclassified error` / `provider busy` lines
  and repeated route races. This is route capacity, not a code fix I can make
  with keys or proxies.
- Models obey one `write_file` for the small `package.json` file, then stop
  writing and re-read saved spec sections; the new hold confirms and stops the
  repeat faster, but a held read cannot force a model to write a missing file.
  The first failing check is `hookwatch/server.mjs` — not a pass on any check.
- Output size is a likely factor on the Horde workers: the selected Horde
  profiles carry small per-call output caps, while `server.mjs` is a large
  file. The run logs did not show a successful large write to test this
  further, so I do not claim a larger cap would pass.

Venice-guest remains unspent (GET only, old build). No keys or signup were used.
No refusal/censorship/safety logic was changed.

## Owner phone action

Pull latest `main` (`git pull`), no keys or signup needed. Nothing else is
required from the phone for this change. If the same live route congestion
recurs, wait for free Horde workers and rerun the same command; the failures
above are live route/model limits, not a missing phone setup.
