# Big-build plain-request proof report — 2026-12-19

This pass removes the pre-seeded spec crutch: each workspace below started empty (no `app-spec.json`, no source, no fixtures) and the user prompt was a plain request. The CLI first ran the original code on the same prompts to reproduce why the small Horde models could not author a valid spec; then the model-driven `app_spec` spec step was implemented and every attempt below ran through the real `bin/termux-code.mjs` CLI on the default Horde route. No stub, scripted or fixture model was used for any attempt.

## Reproduction of the spec-authoring failures (before the fix)

Ran `bin/termux-code.mjs -C /tmp/plain/<task>/attempt-1 --auto --json --max-steps 20` with prompts that also said "at least 1000 lines", timeout 330 s; all three hit `exit 124` after the first steps during a provider outage, with these concrete spec artifacts and errors left on disk:

| Task | Model behaviour / artifact | Exact error or defect |
|---|---|---|
| CLI (recipe box) | Hand-wrote `app-spec.json` (194 bytes) instead of using a spec tool: `{"commands":{"list":"recipe list",...},"collections":{"Recipes":{"fields":{"title":"str","ingredients":"list","instructions":"str"}}}}` | Truncated/unclosed JSON, wrong shape (`collections` is an object map with `fields` object), invalid types `str`/`list`, no top-level `app`, missing commands/domain/routes. Batch limit refused the second `append_file` in one reply; write gate blocked `write_file(recipe_manager.py)` while no valid spec existed. |
| Web (tool-lending API) | Planned Express/Jest/supertest, wrote `api_service/app_spec.json` (20 bytes `{"commands":[]}`) and `api_service/package.json`; never called `expand_app_spec`. | Wrong path, `commands` is an array with handler/options objects, no `app`/`collections`/routes/domain; `app-spec.json` never created at the root. |
| Ledger (money app) | Hand-wrote `app-spec.json` (1509 bytes) with an invented schema: `commands` objects with `handler`/`options`, top-level `roles`, `validation`, `storage`, `persistence`, `cli`, `tests`; no `app` or `collections`. It also persisted in pieces via `write_file`/`append_file`. | `JSON.parse` failed with `Bad control character in string literal at position 889`; schema shape rejected. Truncated replies could also salvage a partial `app-spec.json` (seen again in ledger attempt 1 below). |

Root causes found:

1. There was no small, purpose-built spec authoring tool. The only spec tool was `expand_app_spec`, and the prompt told small models to produce a full large `app-spec.json` by hand. They wrote invalid identifiers/kebab keys, wrong shapes (`collections` as a map, `fields` as an object, `commands` arrays of objects), missing top-level fields (`app`, `domain`, `routes`) and truncated/unclosed JSON.
2. Validation/feedback was not a bounded repair loop that returned the exact schema error in a small, actionable message. Models repeated or abandoned the bad hand-written file.
3. There was no spec gate: models could write code/stub files (or a bad `app-spec.json`) before any valid spec existed, and truncation salvage could land a partial `app-spec.json` directly, bypassing validation.

## Fix implemented

- New `lib/app-gen/spec-step.mjs`: compact field parser (`"title:string"`, `"servings:integer"`, `"status:enum:draft|published|archived"`, aliases `str/int/bool/text/tags`, object forms, kebab→camel field/collection normalization), collection normalizer, automatic `domain`/`commands`/`routes` fill, `buildSpecFromCompact`, `formatSpecProblems`, one-call `author` and piecewise `start`/`add_collection`/`add_field`/`finalize`/`show`, `specStepEligible` (plain app request, no named code-file paths), `initialSpecNote`.
- `lib/tools.mjs`: new `app_spec` tool. `author` builds/validates the spec, writes `app-spec.json` and expands the 11 generator files only when valid; invalid calls write nothing and return `APP_SPEC_INVALID (attempt N/4) — exact errors; nothing was written` plus the corrected call hint. Shared `writeGeneratedFiles` used by `expand_app_spec`.
- `lib/app-gen/spec-util.mjs`: null-safe `validateSpec` with exact shape diagnostics (top-level unknown keys, collections/fields/routes/commands/domain shape, enums, ranges, regex, status transitions). Exports `COMMAND_ACTIONS`, `ROUTE_ACTIONS`, `SPEC_TOP_KEYS`.
- `bin/termux-code.mjs`: removed the deterministic `specFromPrompt` preflight expansion (and old auto-finish). Plain requests now start a spec phase (`SPEC_MAX_ATTEMPTS=4`, `SPEC_MAX_STEPS=8`) with `initialSpecNote`; all write/code tools are held with a clear note while the spec is missing/invalid; failed attempts increment and feed back the exact errors; when attempts/steps are exhausted the turn stops with `stopReason='spec_authoring_failed'`, the exact reason and no stub files. Truncated replies during the spec step land nothing and ask for one small `app_spec` call (no salvage bypass). Failure to author a spec reports the exact reason and falls back cleanly with nothing written.
- `lib/big-build.mjs`: guidance now directs one-call `app_spec` authoring; `detectBigBuild` treats build verb + app noun + "tests" as a big build (default target 1000).
- `lib/tool-docs.mjs`, `lib/efficiency.mjs`, `lib/task-progress.mjs`: `app_spec` registered (docs, mutating tool, write-progress set so an authored spec counts as a verified change).
- `lib/app-gen/spec-from-prompt.mjs`: now only re-exports `layoutFromNamedFiles` for the named-file big-build path.
- Regression tests: `tests/app-gen.test.mjs` (compact authoring + generated suite, invalid/wrong-shape diagnostics, `app_spec` tool invalid-writes-nothing/repair, piecewise path, `specStepEligible`/note; 14 tests), new `tests/spec-step.test.mjs` (bounded repair with held code write and clean no-stub stop; model-authored spec expands and ends `verified_answer`; repair on second call succeeds), updated `tests/big-build.test.mjs` named-file prompt and `tests/composio-phone.test.mjs` tool list.

## Live plain-request runs (real default Horde route, empty workspaces)

Runner `/tmp/plain-run2.sh <task> <attempt> <prompt>` ran `bin/termux-code.mjs -C /tmp/plain2/<task>/attempt-N --auto --json --max-steps 20` with allowed tools `app_spec, expand_app_spec, write_file, append_file, edit_file, bash, run_tests, read_file`, auto-approve, timeout 480 s. Prompts: `build me a recipe box CLI with tests`, `build me a tool-lending web API service with tests`, `build me a personal money ledger app with tests`. No workspace had any pre-existing file.

### 1. CLI — recipe box CLI

| Attempt | Model / route | Turns (model calls / tool calls) | Wall | Exit | Lines (`wc -l`) | Tests | Smoke | Result |
|---|---|---|---|---|---|---|---|---|
| 1 | `horde/Qwen/Qwen4-35B-A3B` + `horde/koboldcpp/demigod-goliath-120b` | 4 model calls / 2 tool calls | 279 s (4m38s) | 0 | **1757** | **19/19 pass** | `node src/app.mjs help`; `add --title "Lentil Soup" --cuisine Italian --servings 4 --prep-minutes 35 --instructions "Simmer lentils" --status draft` created `rec_...`; `list` showed 1 recipe | **SUCCESS** — model called `app_spec(author)` on step 1 (`Authored app-spec.json and expanded 11 files ..., validation attempt 1`), then `run_tests(node --test)` exit 0. |
| 2 | `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` | 7 model calls / 5 tool calls (report: 6 model calls route x6) | 242 s (4m00s) | 0 | **1757** | **19/19 pass** | same `help`, `add`, `list` persisted; verified on the attempt-2 workspace | **SUCCESS** — `app_spec(author)` on step 1, tests pass, concluded with `node --test` passed. |

### 2. Web/API — tool-lending service

| Attempt | Model / route | Turns | Wall | Exit | Lines (`wc -l`) | Tests | Smoke | Result |
|---|---|---|---|---|---|---|---|---|
| 1 | Horde default (route report not written) | 2 steps started | 352 s | 143 killed | 0 | — | — | **FAIL**: model ignored the spec step and used `bash(curl "https://www.google.com/search?q=...")` to "research best practices"; no `app_spec` call and no app files. Killed waiting on Horde. |
| 2 | `horde/koboldcpp/demigod-goliath-120b` ×8 | 9 model calls / 6 tool calls | 202 s (3m21s) | 0 | **1731** | **18/18 pass** | `GET /health` -> `{"ok":true,"app":"tool-lending-api",...}`; `POST /tools` with `{"name":"Drill","description":"Cordless drill","imageUrl":"https://example.com/drill.jpg","category":"power","borrowed":false,"borrowerId":"none"}` -> HTTP 201 created `too_...`; `GET /tools` showed total 1 | **SUCCESS** — `app_spec(author)` on step 2 (`Authored app-spec.json and expanded 11 files ..., validation attempt 1`), tests pass; report verified `npm test passed; grounding check against tool evidence passed`. |

### 3. Money/ledger app

| Attempt | Model / route | Turns | Wall | Exit | Lines (`wc -l`) | Tests | Smoke | Result |
|---|---|---|---|---|---|---|---|---|
| 1 | Horde default (route report not written) | 3 steps started | 352 s | 143 killed | 0 | — | — | **FAIL**: model's first reply hit the token limit; truncation salvage (old code) wrote a 2-line partial `app-spec.json` (381 bytes), then the turn stalled and was killed. Bug fixed: salvage now lands nothing during the spec step and asks for one small `app_spec` call. |
| 2 | `horde/koboldcpp/demigod-goliath-120b` ×11 | 12 model calls / 10 tool calls | 298 s (4m56s) | 0 | **1723** | **18/18 pass** | `node src/app.mjs help`; `add --date 2026-12-19 --description Coffee --amount -4.5 --category food --tags "coffee,cafe" --balance 1246` created `tra_...`; `list` showed 1 transaction | **SUCCESS** with visible bounded repair: attempt 1 sent 1 collection -> exact error "need at least 3 collections for a 1000+ line app (got 1)"; attempt 2 sent 2 collections -> "(got 2)"; attempt 3 added `reports` with 1 field -> `reports: fields must be an array with at least 2 field objects; got 1 field(s)`; attempt 4 valid -> `Authored app-spec.json and expanded 11 files`; `run_tests(node --test)` exit 0; report verified `node --test passed`. |

## Verification summary

| Task | Verified plain-request build(s) | Source lines (`wc -l`) | Test result | Smoke check | Attempts |
|---|---|---|---|---|---|
| Recipe box CLI | cli attempt 1 and attempt 2 | **1757** (attempt 1 & 2) | **19 pass / 0 fail** | `help`, `add`, `list` persisted | 2 / 2 succeeded |
| Tool-lending web API | web attempt 2 | **1731** | **18 pass / 0 fail** | `GET /health`, `POST /tools` -> 201, `GET /tools` | 1 / 2 succeeded; attempt 1 model ignored spec step (curl research) |
| Money ledger app | ledger attempt 2 | **1723** | **18 pass / 0 fail** | `help`, `add`, `list` persisted | 1 / 2 succeeded; attempt 1 killed after old truncation-salvage wrote partial spec (fixed) |

All builds include 11 generated files (`app-spec.json`, `package.json`, `README.md`, `src/{app,cli,domain,persistence,router,search,store,validation}.mjs`, `test/app.test.mjs`), authored from the model's own `app_spec` call with no seeded spec. Independent checks on the preserved workspaces (`/tmp/plain2/<task>/attempt-2` and `/tmp/plain2-verified/<task>`): `wc -l` counts above, `node --test` pass counts above, and the smoke commands above.

## Test suite

- Focused `tests/app-gen.test.mjs`, `tests/spec-step.test.mjs`, `tests/big-build.test.mjs`, `tests/efficiency.test.mjs`, `tests/agent-upgrades.test.mjs` (before the final prompt-matrix/detection follow-up): **88 pass / 0 fail**.
- Focused `tests/composio-phone.test.mjs`, `tests/task-progress.test.mjs`, `tests/natural-stop.test.mjs`, `tests/app-gen.test.mjs`, `tests/spec-step.test.mjs`: **78 pass / 0 fail**.
- Focused `tests/spec-step.test.mjs`, `tests/prompt-matrix.test.mjs`, `tests/secrets-case9.test.mjs`, `tests/todo.test.mjs`, `tests/big-build.test.mjs` after the detection fix: **53 pass / 0 fail**.
- Full `npm test`: **2952 tests, 481 suites, 2952 pass / 0 fail** (duration 366 s). The first full run exposed 3 real regressions from the broad build-with-tests detection (`Create api.test.js and run it` and a secrets prompt were misclassified as plain app builds; prompt-matrix's scripted build did not author a spec). The detection now strips filenames and test-key phrases, the prompt-matrix build script authors a valid `app_spec`, and regression tests for both false positives plus truncated-reply no-salvage were added; the full suite then passed with no weakened assertions.
- No refusal, censorship, provider/model safety logic was touched.

## Remaining limitations / owner action

- Keyless Horde queue latency is still the main variable: each successful run took ~3.5–5 minutes, and two attempt-1 failures were queue/model behaviour (web model curling Google instead of calling `app_spec`; ledger reply truncation now handled by the spec-step fix). The CLI route is not pin-able, so different attempts land on different small Horde models; all succeeded via the same compact `app_spec(author)` path when the model followed the spec note.
- A provider key or a faster/pinned Horde slot would reduce wall time and model-route variance; no key was available in this workspace.
