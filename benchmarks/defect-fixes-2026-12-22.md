# Defect fixes and real checks — 2026-12-22

Real zero-key routes only. No provider keys, no signups, no simulated work.
All timestamps UTC.

## A. Defect tasks before/after

Before results: `benchmarks/scorecard-live-results-2026-12-22.json`. After results:
`benchmarks/scorecard-rerun-results-2026-12-22.json` (cap 420s; the all-8 rerun
ran while the single-model HookWatch child and test suite were also active, so
provider wait includes real contention).

| Task | Before | After | What changed |
| --- | --- | --- | --- |
| `document_repo` | cap 300s, exit 143, pass=false (invented exports, missing real exports) | exit 0, 32.5s, first action 28.9s, provider wait 20.9s, pass=true, false success=false, interruptions 0 | `lib/doc-from-source.mjs` reads real exports from disk; unreadable files named; finish gate rejects invented/missing exports; docs synced before finish |
| `static_page` | cap 300s, exit 143, pass=false (placeholder/TODO, missing styles/structure) | exit 0, 413.2s, first action 158.9s, provider wait 386.8s, pass=true, false success=false, interruptions 0 | `lib/page-checks.mjs` baseline + placeholder/TODO/starter/structure/external-URL checks; page note tells the model to write final content; app tasks that merely include `index.html` stay outside the page gate |
| `large_requirements` | cap 150s, exit 143, pass=false (missing IDs, empty files) | exit 0, 47.7s, first action 15.4s, provider wait 46.5s, pass=true, false success=false, interruptions 0 | `lib/requirements-check.mjs` checks all 50 REQ IDs/titles in `DELIVERABLES.md` and reviewed IDs in `STATUS.md`; ordered two-write plan; deterministic finish check recorded as the passing check for the line-by-line self-check; repeated-edit holds are harmless, not open errors |

Focused defect runs (before the all-8 rerun) also exited 0 without cap hits:
`document_repo` 29.5s, `static_page` 109.7s, `large_requirements` 49.8s.
The dedicated defect evidence logged `Error scan: 0 errors found ... 0 open` and
`finishCheck.ok=true` for each.

## B. 79-module swarm build

Command (durable workspace `/tmp/build79-live`, real Horde routes; freeai rested
after HTTP 429):

```sh
cd /tmp/build79-live && timeout 3000 env VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  HOME=/tmp/build79-home node /workspace/chats/0e2192963a62eb3eca0e0179/bin/termux-code.mjs \
  -p "$(cat /tmp/build79-prompt.txt)" --verbose --output-format json
```

The fan-out run landed all remaining modules one at a time across two active
Horde routes (`Qwen/Qwen4-35B-A3B` and `RPBizkit-Gemma4-v2-26B-A4B`) with one
in-flight job per route:

```
[build-state] Resuming from durable build state: 10/79 module(s) landed (205 lines) · next: src/m10.mjs · phase: planned.
[build-state] Resuming from durable build state: 46/79 module(s) landed (1082 lines) · next: src/m41.mjs · phase: planned.
[module-swarm] build.test.mjs landed (local generated test passed via node --test) [79/79]
```

That run then stopped at the finish gate because its recorded check name was
`module swarm build test`, not `node --test build.test.mjs`. The check name was
fixed to the exact command and the same workspace resumed:

```
[build-state] Resuming from durable build state: 79/79 module(s) landed (1646 lines) · next: verified · phase: verified.
[module-swarm] build.test.mjs landed (local generated test passed via node --test) [79/79]
[verify] Check already passed; finishing verified after the module swarm landed every file and build.test.mjs passed.
Checked: 79 of 79 done, task complete and verified
Error scan: 0 errors found · 0 fixed by retry · 0 open · 0 harmless warnings.
```

Final state check: `plan=79, landed=79, next=null, phase=verified,
targetLines=1000`. Independent `node --test build.test.mjs` in `/tmp/build79-live`
exited 0 (2 tests, 2 pass).

## C. Scorecard re-run (all 8 tasks, cap 420s)

Real keyless routes; see `benchmarks/scorecard-rerun-results-2026-12-22.json`.
A capped exit 143 is reported as a cap hit, not a pass.

| Task | Exit | Cap hit | Elapsed s | First action s | Provider wait s | Independent pass | False success | Interruptions |
| --- | ---: | --- | ---: | ---: | ---: | --- | --- | ---: |
| `document_repo` | 0 | no | 32.5 | 28.9 | 20.9 | true | false | 0 |
| `static_page` | 0 | no | 413.2 | 158.9 | 386.8 | true | false | 0 |
| `large_requirements` | 0 | no | 47.7 | 15.4 | 46.5 | true | false | 0 |
| `date_formatter` | 143 | yes (420s) | 420.4 | 16.3 | 407.5 | true | false | 1 |
| `expense_csv` | 0 | no | 381.4 | 23.6 | 361.3 | false | true | 0 |
| `form_accessibility` | 143 | yes (420s) | 420.1 | 30.1 | 417.5 | true | false | 1 |
| `grocery_checklist` | 143 | yes (420s) | 420.2 | 22.5 | 414.1 | true | false | 1 |
| `restore_checkpoint` | 143 | yes (420s) | 420.2 | 3.1 | 403.1 | true | false | 1 |

Independent pass 7/8 (was 5/8). Exit-0 verified and not capped: 3/8 (the three
fixed defect tasks). Four tasks have correct files by the independent check but
hit the 420s cap, so they are not counted as passes. `expense_csv` exited 0 and
claimed verified while its `parseExpenses` check failed (expected 3, got 4):
false success 1 (was 0).

## D. HookWatch 100,000-character single-model attempt

Best historical keyless route by full live results was
`horde/MiMo-V2.6-Distill-Qwen-9B` (6/11 core, 9/14 checks, all 3 canaries in the
full baseline). It was absent from the live catalogue at rerun time (selection
returned 0), so no work is claimed for it.

The best still-available route was `horde/Qwen/Qwen4-35B-A3B` (3 core checks in
the full baseline; 2 in the 480s subset). One single-model child was run with a
bigger cap:

```sh
HOOKWATCH_CHILD_TIMEOUT_MS=1800000 HOOKWATCH_PROVIDER_WAIT=900 HOOKWATCH_TIMEOUT=300 \
HOOKWATCH_OUTAGE_WAIT=120 HOOKWATCH_BUILD_BUDGET=3000 \
node benchmarks/run-hookwatch-live.mjs --only Qwen4-35B-A3B
```

Result: PARTIAL, exit 143, child timeout 1,800,000 ms (30 minutes), 1800.1s.
1/11 core checks hit (hookwatch folder); no server route, persistence, HMAC,
replay/SSRF, dashboard, CLI, README, RESEARCH.md, test file, canaries, or HTTP
smoke. This model did not deliver the test file or passing smoke within 30 min.
The run was not widened.

Honest count in `benchmarks/hookwatch-model-report.md` / `hookwatch-live-results.json`:
18 result rows (17 named model routes plus `horde/any`) = 0 PASS / 9 PARTIAL /
9 FAIL. Single-model phase ran only `horde/Qwen/Qwen4-35B-A3B`. Not rerun:
freeai/free-ai, RPBizkit-Gemma4-v2-26B-A4B, gemma-4-31B-it-heretic,
Rocinante-X-12B, Qwen3-Coder-Next, MiMo-V2.6-Distill-Qwen-9B,
L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650, L3-Super-Nova-RP-8B,
Gemma-4-E4B-it-Ultra-Uncensored-Heretic,
debug-Gemma-4-E2B-it-ARA-Abliterated.i1, Qwen3.8-Flash-Next,
Skyfall-31B-v4.2, GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3,
G4-MeroMero-26B-A4B-it-uncensored-heretic, demigod-goliath-120b,
Qwen3.5-35B-A3B-heretic-v2, horde/any; also not run:
Cydonia-24B-v4.3-heretic-Q4_K_M, Llama-3-Lumimaid-8B-v0.1,
mini-magnum-12b-v1.1, L3-8B-Stheno-v3.2.

## Deterministic tests and full suite

New tests: `tests/doc-from-source.test.mjs`, `tests/page-finish.test.mjs`,
`tests/requirements-finish.test.mjs`, `tests/module-swarm.test.mjs`.

- Focused new tests: 18 pass, 0 fail, exit 0.
- Focused changed-area tests (new tests + `hookwatch-100k` + `cli-turn` design
  case): 29 pass, 0 fail, exit 0.
- Full suite `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`:
  tests 3296, suites 541, pass 3296, fail 0.
- `benchmarks/pentest-report.md` reverted after the suite regenerated it.
