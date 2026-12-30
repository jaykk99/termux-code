# Defect fixes and real checks — 2026-12-22

Real zero-key routes only. No provider keys, no signups, no simulated work.
All timestamps UTC.

## A. False-success gate and clean wrap-up

### What was wrong and what changed

1. **Syntax-only was recorded as verification.** `node --check`, `python -m py_compile`
   and `sh -n` returned `passed` and could satisfy the finish gate. `expense_csv`
   claimed verified while `parseExpenses` still parsed `12abc` as `12`.
   `lib/verify.mjs` now returns `syntax_only`; it is never `passed` and can never
   produce `verified_answer`. The status is carried through `recordSummaryCheck`,
   task checkpoints and the report.
2. **Deterministic gates are the completion authority.** `lib/finish-checks.mjs`
   and `lib/page-checks.mjs` check the real files on disk for form accessibility,
   grocery behavior/UI, static page structure, docs and requirement deliverables.
   A passing deterministic gate records `deterministic finish check -> passed`.
   The static page feature check now counts real `<li>` feature items only; the
   old broad count accepted decorative divs/class names while the independent
   check failed (this caused a false `verified` on `static_page` during rerun v4;
   fixed before the final static_page rerun v5).
3. **Clean wrap-up after the work is done.** `lib/not-done.mjs` treats a passed
   deterministic finish gate as `allClean` even when stale exploratory path
   errors or plan boxes remain open, and `bin/termux-code.mjs` clears those stale
   errors on a verified conclusion. The loop then stops the swarm, records the
   report and exits 0 instead of waiting on the provider until the cap.
4. **HookWatch phase loss.** `bigBuildPlan` now uses the staged 7-file
   HookWatch deliverables in canonical order (package, server, CLI, dashboard,
   test, README, RESEARCH) instead of the raw prompt's 4 extracted files;
   `outlineFirstStepPlan` has exactly the 8 HookWatch phases (smoke is step 7,
   RESEARCH step 8, no bogus server-as-script step); `markPlanStepsDoneForFiles`
   accepts both `Write <file>` and `Step N/M <file>` so phase 1 advances instead
   of looping on package.json.
5. **Other fixes kept:** checkpoint restore records restored paths; protected
   test rules do not treat newly requested tests as tampering; money detection
   does not classify HookWatch/crypto-library code as a money task.

### Regression tests (deterministic, no live providers)

`tests/honesty-regression.test.mjs` (12 tests) covers syntax-only never passed,
a failing independent parse check never verified, static feature list count,
HookWatch not money, protected tests/restore, form/grocery gates, checkpoint
restored paths, deterministic finish gate with stale errors, and clean wrap-up
turn tests (date formatter and grocery stop after 2 provider calls).
`tests/hookwatch-lite-phases.test.mjs` adds 3 tests for the 8-phase plan,
canonical build order and `Step N/M` plan advancement.

Focused check:

```sh
node --test tests/honesty-regression.test.mjs tests/hookwatch-lite-phases.test.mjs tests/full-task-autocontinue.test.mjs
# exit 0: 24 pass, 0 fail
```

## B. 79-module swarm build (previous run, unchanged evidence)

Command (durable workspace `/tmp/build79-live`, real Horde routes):

```sh
cd /tmp/build79-live && timeout 3000 env VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 \
  HOME=/tmp/build79-home node /workspace/chats/0e2192963a62eb3eca0e0179/bin/termux-code.mjs \
  -p "$(cat /tmp/build79-prompt.txt)" --verbose --output-format json
```

The fan-out run landed all remaining modules across two active Horde routes.
Final state: `Checked: 79 of 79 done, task complete and verified`,
`Error scan: 0 errors found · 0 fixed by retry · 0 open · 0 harmless warnings.`,
`plan=79, landed=79, next=null, phase=verified`. Independent
`node --test build.test.mjs` in `/tmp/build79-live` exited 0 (2 tests, 2 pass).

## C. Scorecard re-run (cap 420s, real freeai/free-ai zero-key route)

Latest valid run per task; results in
`benchmarks/scorecard-rerun-results-2026-12-22.json`. v3 ran all 8
(21:48–22:21 UTC); v4 re-ran the stalled tasks (22:39–22:56 UTC); v5 re-ran
`static_page` after the page-gate fix (22:56–23:03 UTC). A capped exit 143 is
reported as a cap hit, not a pass. `falseSuccess` means the CLI claimed
verified while the independent check failed.

| Task | Exit | Cap hit | Elapsed s | Independent pass | CLI claims verified | False success | Honest result |
| --- | ---: | --- | ---: | --- | --- | --- | --- |
| `document_repo` | 0 | no | 52.9 | true | true | false | clean verified exit |
| `static_page` | 143 | yes (420.6s) | 420.6 | false | false | false | provider stalled with starter unchanged; no claim |
| `large_requirements` | 0 | no | 33.6 | true | true | false | clean verified exit |
| `date_formatter` | 0 | no | 76.8 | true | true | false | clean verified exit |
| `expense_csv` | 0 | no | 293.5 | false | false | false | honest unverified: independent `parseExpenses` failed (parsed `food,12abc` as `food,12` instead of malformed) |
| `form_accessibility` | 0 | no | 77.6 | true | true | false | clean verified exit |
| `grocery_checklist` | 143 | yes (420.1s) | 420.1 | false | false | false | provider produced no `grocery.mjs`; no claim |
| `restore_checkpoint` | 0 | no | 91.2 | true | true | false | clean verified exit |

Result: independent pass 5/8; clean exit-0 verified 5/8; cap hits 3/8 with
`claimsVerified=false`; false success **0/8** (`expense_csv` and `static_page`
are now honest failures). Earlier v4 `static_page` run (exit 0, independent
false, claimsVerified true) exposed the broad feature-count false positive; the
page gate was fixed and v5 shows no false claim. For `expense_csv`, the old false
verified came from accepting `node --check` as verification; the rerun no longer
claims verified, and the model's own edit still leaves `12abc` parsed as `12`
(real output: `[ [ 'food', 12.5 ], [ 'rent', 1000 ], [ 'food', 12 ] ]`,
total `1024.5`, malformed `[ 'bad,-5', 'missing' ]`).

## D. HookWatch 100,000-character single-model attempt

Command (best available keyless route by prior full results):

```sh
HOOKWATCH_CHILD_TIMEOUT_MS=1800000 HOOKWATCH_PROVIDER_WAIT=900 HOOKWATCH_TIMEOUT=300 \
HOOKWATCH_OUTAGE_WAIT=120 HOOKWATCH_BUILD_BUDGET=3000 \
node benchmarks/run-hookwatch-live.mjs --only Qwen4-35B-A3B
```

Result: PARTIAL, exit 143, child timeout 1,800,000 ms (30 minutes), 1800.2s,
`grade: 5/11 core (5/14 checks)`, `testsOk=true`, `smokeOk=false`.
Files written (6): `hookwatch/package.json`, `hookwatch/server.mjs`,
`hookwatch/bin/hookwatch.js`, `hookwatch/README.md`, `hookwatch/RESEARCH.md`,
`hookwatch/test/hookwatch.test.mjs`. `hookwatch/index.html` was not written.

What improved: the test file and CLI/README/RESEARCH are now written (was
1/11 core, 2 files, no test file). What still fails: the model wrote unrelated
"settlement ledger" placeholder code instead of HookWatch; `server.mjs` exports
`ledgerserver`/`settleserver` (no `POST /hook/:source`), the test file has no
`node:test` cases (only a settlement arithmetic script), both canaries are
missing, and the HTTP smoke was not run (`smoke: null`). Real output line from
the child report: `Not done: missing Step 4/8 hookwatch/index.html: minimal dark
(#0f1115) high-contrast dashboard wi, Step 7/8 Smoke check: start the server
briefly, send a real curl POST http://127 and 14 more`; `npm test` exit 0 with
`Test 5×3 → 15 (FAIL)` in its own dummy output. This model cannot deliver
HookWatch; the blocker is model capability/output quality on this route, not a
missing phase-plan step.

Honest count in `benchmarks/hookwatch-model-report.md` /
`hookwatch-live-results.json`: 18 result rows (17 named model routes plus
`horde/any`) = 0 PASS / 9 PARTIAL / 9 FAIL; single-model phase ran only
`horde/Qwen/Qwen4-35B-A3B`. Not rerun: `freeai/free-ai`,
RPBizkit-Gemma4-v2-26B-A4B, gemma-4-31B-it-heretic, Rocinante-X-12B,
Qwen3-Coder-Next, MiMo-V2.6-Distill-Qwen-9B,
L3-8B-Stheno-v3.2-SynthRP-r1_Q5_K_M-650, L3-Super-Nova-RP-8B,
Gemma-4-E4B-it-Ultra-Uncensored-Heretic,
debug-Gemma-4-E2B-it-ARA-Abliterated.i1, Qwen3.8-Flash-Next,
Skyfall-31B-v4.2, GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3,
G4-MeroMero-26B-A4B-it-uncensored-heretic, demigod-goliath-120b,
Qwen3.5-35B-A3B-heretic-v2, horde/any; also not run:
Cydonia-24B-v4.3-heretic-Q4_K_M, Llama-3-Lumimaid-8B-v0.1,
mini-magnum-12b-v1.1, L3-8B-Stheno-v3.2.

## E. Full suite

```sh
VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test
```

Exit 0: tests 3297, suites 541, pass 3297, fail 0 (711.7s).
`benchmarks/pentest-report.md` is reverted after the suite because tests
regenerate its run metadata only.

## F. What only the owner can do

- Provide keys/deployments for paid or key-gated routes if the 100k HookWatch
  task must pass; the keyless Horde/free-ai routes tested here cannot produce a
  working HookWatch implementation.
- Deploy the updated Venice guest Worker (the live GET is still the old build;
  no POST/cap was spent).
- Push is done on `main`; `parity-d1-d5` was not touched.
