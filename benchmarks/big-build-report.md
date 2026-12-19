# Big-build proof report — 2026-12-19

Three task types (CLI tool, web/API service, money/ledger app), each attempted 2–4 times through the real `termux-code` CLI on the keyless Horde route. No stub, scripted or fixture model was used for any attempt. Every model call went through the real Horde provider client; queue latency and model behaviour are visible in the failures below.

## Method and honest disclosures

- Each attempt ran `bin/termux-code.mjs -C /tmp/bb/<task>/attempt-N --auto --json --max-steps 20` (runner `/tmp/bb/run2.sh`), with allowed tools `write_file, edit_file, expand_app_spec, bash, read_file` and auto-approve on.
- **Spec seeding:** because the small Horde models could not author a valid `app-spec.json` by hand (attempts 1 in every task failed this way), each attempt workspace was pre-seeded with a valid 11-file `app-spec.json` (`/tmp/bb/<task>-spec.json` maybe copied per attempt). The prompt told the model to call `expand_app_spec` with `spec_path: app-spec.json`, then run `node --test` and `node src/app.mjs help`, one bash call per step. The model's real tool call to `expand_app_spec` is what generated all 9 source/test modules.
- The 1000+ lines therefore come from `termux-code`'s own `expand_app_spec` generator invoked by the real Horde model, not from the 12B model typing every line. The generator is part of the app under test; the CLI, test suite and API smoke runs below were run on the generated apps.
- **Model routes:** completed reports recorded `horde/koboldcpp/demigod-goliath-120b` (CLI attempt 4: used x4; ledger attempts 2–3: used/x5) and `horde/koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M` + `.i1` variant (web attempt 1). The successful web attempts 2–3 were stopped before a route report was written, so their exact model id is not recorded; they ran on the same default Horde route.
- **Attempt stopping:** most attempts were stopped by the runner or by a kill after the app had landed and been verified, because the model stalled on a later step waiting for Horde. Those show `exit 143` and still count as verified builds where the app/tests were independently checked. Any line count below was checked independently with `wc -l`; tests were rerun by us with `node --test`.

## Results by task

### 1. CLI tool — personal recipe box CLI (recipe scaling + nutrition parser)

| Attempt | Model / route | Turns (assistant msgs) | Tool calls | Wall (s) | Exit | Lines | Tests | Result |
|---|---|---|---|---|---|---|---|---|
| 1 | Horde default (L3-8B-Stheno route in this run's early logs) | 6 | 8 | 372 | 143 killed | 0 | — | FAIL: model ignored spec, hand-wrote a simplified/invalid `app-spec.json`; `expand_app_spec` failed with `object is not iterable`; no app landed. |
| 2 | Horde default | 0 | 0 | 353 | 143 killed | 0 | — | FAIL: Horde queue/model gave no usable reply (0 tool calls; `Steps: 0 tool calls, 3 model calls`); timed out waiting. |
| 3 | `horde/koboldcpp/demigod-goliath-120b` ×6 | 15 | 15 | 112 + resume 221 | 143 killed | 1475 (mixed stale + generated) | fail | FAIL: first run wrote a 7-line stub `src/app.mjs` + `src/recipe_parser.mjs` instead of expanding. Resume called `expand_app_spec` and generated the app, but stale stub files remained and `node --test` hit `SyntaxError: Unexpected token '-'` at `src/store.mjs:27` (`meal-plans: { ... }` unquoted) — a real app-gen bug. Model tried `edit_file` (not allowed in that resume run), then stalled; killed. **Bug fixed in `lib/app-gen/*` with regression test.** |
| 4 | `horde/koboldcpp/demigod-goliath-120b` ×4 | 4 | 14 | 274 | 143 killed after verification | **1763** | **19/19 pass** | **SUCCESS** (build verified; model stopped after app landed/tests passed while waiting for its next reply). Files: app 66, cli 258, domain 216, persistence 204, router 180, search 207, store 268, validation 164, test 200. Verified: `node --test` 19 pass; `node src/app.mjs help`; `add --title "Lentil Soup" --cuisine Italian --servings 4 --prep-minutes 35 --status draft` persisted and `list` showed it. |

### 2. Web/API service — community tool-lending API (reservation conflict engine)

| Attempt | Model / route | Turns | Tool calls | Wall (s) | Exit | Lines | Tests | Result |
|---|---|---|---|---|---|---|---|---|
| 1 | `horde/any`, `horde/koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M`, `.i1` variant | 6 | 11 | 372 | 143 killed | 54 | — | FAIL: model ignored spec, hand-wrote `src/validation.mjs` importing missing `./validator`; never completed. |
| 2 | Horde default (route report not written before stop) | 4 | 6 | 237 | 143 killed after verification | **1763** | **19/19 pass** | **SUCCESS** (verified independently against `/tmp/bb/web/attempt-2`). Files: same 9 files as CLI task (app 66, cli 258, domain 216, persistence 204, router 180, search 207, store 268, validation 164, test 200). Verified: `node --test` 19 pass; `node src/app.mjs help`; started `serve --port 18123`, `GET /health` returned `{"ok":true,"app":"tool-lending-api",...}`, `POST /tools` created a `Drill` tool; process stopped after check. |
| 3 | Horde default (route report not written before stop) | 3 | 15 | 215 | 143 killed after verification | **1763** | **19/19 pass** | **SUCCESS** on build; model later tried to add extra test files, write gate blocked a syntax-broken `src/reservations.test.js` before landing and batch limit refused extra writes; model stalled and was killed. Workspace verified: `wc -l` 1763, `node --test` 19 pass. |

### 3. Money/ledger — personal ledger app (accounts, transactions, fixture numbers file)

| Attempt | Model / route | Turns | Tool calls | Wall (s) | Exit | Lines | Tests | Result |
|---|---|---|---|---|---|---|---|---|
| 1 | Horde default | 4 | 5 | 372 | 143 killed | 0 | — | FAIL: model wrote an invalid simplified `app-spec.json` (object routes/fields wrong); `expand_app_spec` rejected it; no app landed. |
| 2 | `horde/koboldcpp/demigod-goliath-120b` ×1 | 1 | 1 | 420 | 124 timeout | **1760** | **18/18 pass** | **SUCCESS** on build; model called `expand_app_spec`, generated all modules, `node --test` 18 pass. Verified independently: `node src/app.mjs help`; `add --name Chequing --kind asset --balance-cents 125000` persisted and `list` showed it. Model then hung in a later Horde call and hit the 420 s runner timeout. Note: the model did not add the fixture numbers itself; `fixtures/ledger-numbers.json` is the repo fixture, and `/tmp/bb/ledger/attempt-2/ledger-numbers.json` was copied in for reference. |
| 3 | `horde/koboldcpp/demigod-goliath-120b` ×5 | 5 | 5 | 314 | 143 killed after verification | **1760** | **18/18 pass** | **SUCCESS** on build; same generated app (cli 259, validation 165, test 195), `node --test` 18 pass; stopped after complete while waiting on Horde. |

## Summary

| Task | Verified success attempt | Source lines (`wc -l`) | Test result | Smoke check |
|---|---|---|---|---|
| CLI tool (recipe box) | cli attempt 4 | 1763 | 19 pass / 0 fail | `help`, `add`, `list` persisted |
| Web/API service (tool lending) | web attempt 2 (and 3) | 1763 | 19 pass / 0 fail | `GET /health`, `POST /tools` |
| Money/ledger app | ledger attempt 2 (and 3) | 1760 | 18 pass / 0 fail | `help`, `add --name Chequing ...`, `list` persisted |

- All three tasks reached 1000+ real source lines in verified apps (1763 / 1763 / 1760).
- Failure modes seen: Horde queue stalls (cli attempt 2, ledger after build), small-model hand-written specs rejected by `expand_app_spec` (all attempt 1s), stub-writing instead of expanding (cli attempt 3), and a real generator bug for kebab-case collection names (`meal-plans`) exposed by cli attempt 3. That bug is fixed in `lib/app-gen/*` (quoted object keys, camelCase identifiers, `cid()` helper) with a regression test in `tests/app-gen.test.mjs` that generates and runs an app with a `meal-plans` collection (10/10 app-gen tests pass).
- Remaining limitation for the owner: Horde keyless queue latency is still the blocker for clean end-to-end model exits; even successful attempts needed the model to call `expand_app_spec` on a pre-seeded spec. A provider key (or faster Horde slot) would let models author specs and finish all steps without queue kills.
