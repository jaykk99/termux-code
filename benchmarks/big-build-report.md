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


# Massive plain-request build — inventory & invoicing system (3000+ lines, 20+ modules) — 2026-12-19

This pass asked for a much larger app from one plain request, on the real default Horde route, with an empty workspace and no seeded spec or fixture model. Prompt used for every attempt below:

```text
Build me a complete inventory and invoicing system for a small shop. It needs user login with roles, stock tracking, an HTTP API, a CLI, reports, CSV import and export, and exact money handling for invoices with line items, tax, discounts, payments and refunds. Use exact decimal/integer-cent math, never floats. Include tests and make it production-sized: at least 3000 lines across 20 or more modules.
```

Runner (empty directory per attempt):

```text
node bin/termux-code.mjs -C /tmp/massive/invoice-app/attempt-N --no-update-check --quiet --output-format json \
  --session massive-invoice-app-N \
  --allowed-tools app_spec,expand_app_spec,write_file,append_file,edit_file,bash,run_tests,read_file \
  --timeout 35 --provider-wait 90 -n 12 --max-turns 20 -p "<prompt above>"
```

External timeout: 540 s for attempts 1-5 (`/tmp/massive-run.sh`), 720 s for attempts 6-7 (`/tmp/massive-run2.sh`). Workspaces: `/tmp/massive/invoice-app/attempt-1..7`.

## What was built and fixed

- Feature suite inference: `lib/app-gen/feature-schema.mjs` (`featureHintForPrompt`, `inferFeatures`) detects the business request (auth, inventory, invoicing, payments, money, CSV, reports, API, audit, migrations) and turns on `spec.features.suite`. Canonical collections added automatically: `users`, `sessions`, `stock-items`, `customers`, `invoices`, `invoice-lines`, `payments`, `refunds`, `stock-movements`, `audit-log` (10 collections).
- Feature templates: `lib/app-gen/feature-templates/` adds 20 code templates and 9 test templates. A suite build is 28 code modules and 41 generated files: 29 files under `src/` (28 `.mjs` modules plus `src/field-schemas.json`), 10 test files, `package.json` and `README.md`; `app_spec` also writes `app-spec.json`. The padding gate remains strict and unchanged (module floor, duplicate limits, long-line limit, test share, assertion floor).
- Target honored: `lib/app-gen/spec-step.mjs` resolves target lines from `target_lines`, the request hint, or `ctx.specTargetLines`/`args.target_lines`; `bin/termux-code.mjs` passes the target and feature hint into tool context; `lib/tools.mjs` `app_spec` honors them on every path. A non-suite 5000-line target now fails `SPEC_TOO_SMALL` instead of silently generating ~1750 lines for 1000.
- Scalability fixes found while stretching to larger/more collections:
  - `gen-validation.mjs`: suite builds load field schemas from `src/field-schemas.json` (data file, ignored by padding) instead of one generated validator line per field. This fixed `src/validation.mjs` 59% structural / 43% normalized duplicate failures at 11-13 collections; a custom 13-collection suite (3 model-named collections + 10 canonical) now passes the gate with 28 modules and 4647 substantive lines.
  - `gen-cli.mjs`: collection flag tables are built at runtime from `FIELD_SCHEMAS` instead of per-collection generated text, and the feature flag text is split into short lines. This fixed `src/cli.mjs: 2% lines over 200 chars (stuffed lines)` at 13 collections.
  - Template fix found by final smoke: `stockReference` in `cli-auth-commands.mjs` called itself recursively; fixed to read positional id/sku or `--id`/`--sku`.
  - `audit.mjs`: audit chain orders by strictly increasing `at` timestamps, so same-ms writes do not depend on ID ordering.
- Live spec/test loop fixes:
  - `bin/termux-code.mjs`: during the active spec step, shell tools (`bash`, `run_tests`, `process`) are now held with `SPEC_FIRST` (in addition to code-write tools). Attempt 2 wasted all 8 spec steps on web_search/npm install; attempt 4 was held 4 times, then called `app_spec(author)` successfully on its own.
  - `lib/tools.mjs`: `run_tests` normalizes `node --test test/` (and `tests/`, `./test`) to `node --test`. Node 24 treated the directory argument as a module path, which made attempt 5's otherwise-passing suite look failed with `Cannot find module .../test`.
  - `package.json`: full test script now includes `tests/app-gen.test.mjs`, `tests/spec-step.test.mjs`, `tests/feature-suite.test.mjs`.
- No refusal, censorship, provider/model safety logic was changed.

## Live attempts (real default Horde route, empty workspaces)

All 7 attempts ended with exit 124 (SIGTERM from the external runner timeout) during provider waits; attempts 3-7 still produced complete generated workspaces before the timeout, and attempts 4-7 had passing test suites verified independently. There was no seeded spec, stub or fixture model.

| Attempt | Model / routes | Turns (model steps) | Wall / exit | Code lines (`wc -l`) | Test result | Smoke result | Result / exact failure |
|---|---|---|---|---|---|---|---|
| 1 | Horde default; no provider route completed | 1 step started; 0 tool calls (4 model calls attempted) | 540 s / 124 | 0 | — | — | **Baseline old code:** provider routes unavailable; no files written. |
| 2 | Horde default; route metadata not recorded | 8 model steps; bash web_search / plan / npm install attempts | 540 s / 124 | 0 | — | — | **FAIL:** model ignored `app_spec`, tried web search and npm install (`404 @types/csv-parser`, `404 @types/ts-jest`); spec step stopped with `app-spec authoring failed because the spec step did not finish within 8 model steps. Exact reason: no validation result was returned. Nothing was generated and no stub file was written.` Auto-continue then waited on provider outage; timeout. |
| 3 | `horde/koboldcpp/demigod-goliath-120b` x7, `horde/koboldcpp/Synchopate-Qwen4-35B-A3B-Abliterated-MaxQ-16GB`, `horde/Qwen/Qwen3.8-Flash-Next` | 10 steps | 540 s / 124 | **5072** src (28 modules), 972 test lines, 6044 total | **FAIL** (independent `node --test`): `SyntaxError: The requested module './persistence.mjs' does not provide an export named 'Persistence'` after model self-edit of `src/app.mjs`; 38 files before JSON schema fix | Not run (suite broken; later modified by model) | **FAIL/timeout:** `app_spec` authored a suite with an extra custom collection `inventory`; model then edited `src/app.mjs` and hit provider outage before verification. `wc -l src/*.mjs` 5072. |
| 4 | `horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`, `horde/Qwen/Qwen4-35B-A3B`, `horde/koboldcpp/demigod-goliath-120b` | 4 steps (4 bash calls held by shell gate, then `app_spec(author)` validation attempt 1) | 540 s / 124 | **4995** src across 28 modules; 960 test lines; 10 test files | **68 pass / 0 fail** (independent `node --test`) | **PASS:** CLI smoke on attempt-4 workspace: bootstrap-admin admin; login ok; stock-add WID-100 qty 10 price 10000 taxBps 1300; customer; invoice INV-202612-0001 issued subtotal 20000 tax 2600 total 22600; payment 10000 balance `$126.00 CAD`; dashboard sales 22600 tax 2600 balance 12600; CSV header `id,sku,name,category,...`; integrity ok checksum `88b4fe2a...`; audit ok 10 entries | **Generated complete app, timeout:** `app_spec` expanded 41 files; then provider outage during verification; runner killed at 540 s. |
| 5 | `horde/koboldcpp/demigod-goliath-120b` x6, `horde/koboldcpp/Synchopate-Qwen4-35B-A3B-Abliterated-MaxQ-16GB` x3 | 10 steps; `app_spec` attempt 1 invalid (`collections is required: an array of 3 ...`), attempt 2 authored suite | 540 s / 124 | **4967** src across 28 modules; 955 test lines; 10 test files | **67 pass / 0 fail** (independent `node --test`) | **PASS:** same CLI smoke on attempt-5 workspace: admin/login; stock WID-100 qty 10 taxBps 1300; invoice issued subtotal 20000 tax 2600 total 22600; payment balance `$126.00 CAD`; dashboard total 22600 tax 2600 balance 12600; CSV header `id,sku,name,...`; integrity ok; audit ok 10 entries | **Generated complete app, timeout:** model called `run_tests(node --test test/)`; Node 24 failed with `Cannot find module '/tmp/massive/invoice-app/attempt-5/test'`; provider outage then timeout. Fixed later by `run_tests` normalization. |
| 6 | `horde/koboldcpp/demigod-goliath-120b` x3, `horde/koboldcpp/Synchopate-Qwen4-35B-A3B-Abliterated-MaxQ-16GB` x6 | 10 steps; `app_spec` attempt 1 had 3 field-modifier errors (`products.fields[2].price`, `invoices.fields[2].totalAmount`, `payments.fields[2].amount`), attempt 2 authored 41 files | 720 s / 124 | **4959** src across 28 modules; 955 test lines; 10 test files | **67 pass / 0 fail** (independent `node --test`) | **PASS:** CLI smoke on attempt-6 workspace: admin/login; stock WID-100 qty 10 price 10000 taxBps 1300; invoice issued subtotal 20000 tax 2600 total 22600; payment balance `$126.00 CAD`; dashboard total 22600 tax 2600 balance 12600; CSV rows 1; integrity ok; audit ok 10 entries | **Generated complete app, timeout:** reply hit token limit once and was continued; model tried `web_search` (unavailable), then provider outage during `npm test` verification; killed at 720 s. |
| 7 | `horde/koboldcpp/demigod-goliath-120b` x2, `horde/koboldcpp/Synchopate-Qwen4-35B-A3B-Abliterated-MaxQ-16GB` x2, `horde/Qwen/Qwen3.8-Flash-Next` x3 | 8 steps; `app_spec` attempt 1 `need at least 3 collections`, attempt 2 authored 41 files | 720 s / 124 | **4987** src across 28 modules; 963 test lines; 10 test files | **69 pass / 0 fail** (independent `node --test`) | **PASS:** CLI smoke on attempt-7 workspace: admin/login; stock WID-100 qty 10 price 10000 taxBps 1300; invoice issued subtotal 20000 tax 2600 total 22600; payment balance `$126.00 CAD`; dashboard total 22600 tax 2600 balance 12600; CSV rows 1; integrity ok; audit ok 10 entries | **Generated complete app, timeout:** model later called `app_spec` again with a recipe spec; existing files were not overwritten (`expanded 0 files`), so the invoice suite stayed intact; provider outage then timeout. |

Attempt 3's tests failed only after model self-edit; attempts 4-7 suites are intact and pass. Attempts 4-7 generated 41 files each (29 under `src/`, 10 test files, `package.json`, `README.md`), 28 code modules each, before any model confusion.

## Verification of the finished app (final generator + live generated workspaces)

- Generated final canonical suite in `/tmp/massive/local-suite-final`: gate `true`; 41 generated files; 28 code modules; `wc -l src/*.mjs` = **4950** lines (10 test files, 958 test lines).
- Generated app tests: `node --test` in `/tmp/massive/local-suite-final` -> **68 pass / 0 fail**.
- CLI smoke (`node src/app.mjs --db /tmp/final-smoke2.json ... --json`):
  - `bootstrap-admin --email admin@shop.test --password secret123 --name "Shop Admin"` -> admin admin@shop.test, role admin, 64-char token.
  - `login --email admin@shop.test --password secret123` -> ok role admin.
  - `stock-add --sku WID-100 --name Widget --category general --quantity 10 --reorder-level 3 --unit-cost-cents 6000 --unit-price-cents 10000 --tax-rate-bps 1300` -> qty 10, price 10000, taxBps 1300.
  - `stock-receive WID-100 --quantity 5` -> qty 15; `stock-adjust WID-100 --delta -2` -> qty 13.
  - `customer-add --name "Acme Corp" --email billing@acme.test` -> created.
  - `invoice-create --customer-id <id> --lines '[{"stockItemId":"<id>","quantity":2,"unitPriceCents":10000,"taxRateBps":1300}]' --issue` -> INV-202612-0001 issued, subtotal 20000, tax 2600, total 22600.
  - `payment-record <invoice-id> --amount-cents 10000 --method cash` -> payment `pay_mxutm8kx_...`, balance `$126.00 CAD`, status partial.
  - `csv-export --collection stock-items` -> 1 row, header `id,sku,name,category,quantity,reorderLevel,unitCostCents,unitPriceCents,taxRateBps,active`, row `...,WID-100,Widget,general,11,3,6000,10000,1300,true`.
  - `report-dashboard` -> sales total 22600, tax 2600, paid 10000, balance 12600.
  - `integrity-check` -> ok true, checksum `e1334204692ad05e4c011855a6e435ac7c1ab0bee353d756ff0cc3c153faabd1`; `audit-verify` -> ok true, 12 entries; `invoice-show` -> status partial, paid 10000, balance 12600, 1 line, 1 payment.
- HTTP smoke (`node src/app.mjs --db /tmp/final-http.json serve --port 4199`):
  - Server: `Invoice App listening at http://127.0.0.1:4199`.
  - Unauthenticated `GET /api/stock` -> 401 `authorization bearer token required`.
  - `POST /api/auth/bootstrap` -> 201 admin; `POST /api/auth/login` -> 200 role admin; `GET /api/auth/me` -> 200 admin perms `['*']`.
  - `POST /api/stock` -> 201 API-100 qty 10; `GET /api/stock` -> 200 total 1; `POST /api/stock/:id/receive` qty 5 -> 200 qty now 15.
  - `POST /api/customers` -> 201; `POST /api/invoices` -> 201 INV-202612-0001 draft subtotal 20000 tax 2600 total 22600; `POST /api/invoices/:id/issue` -> 200 issued.
  - `POST /api/payments` -> 201 balance `$126.00 CAD`; `GET /api/reports/dashboard` -> 200 sales 22600 balance 12600.
  - `GET /api/csv/export/stock-items` -> 200 rows 1, includes API-100; `GET /api/self-check` -> 200 `ok: true`, checks collections/audit-chain/integrity all true.

## Tests

- Focused tests on changed modules: `node --test tests/feature-suite.test.mjs tests/spec-step.test.mjs tests/app-gen.test.mjs tests/tools.test.mjs` -> **74 tests, 13 suites, 74 pass / 0 fail** (8.6 s).
- Full `npm test` (includes the new suite): **2976 tests, 481 suites, 2976 pass / 0 fail**, duration 369.4 s (exit 0). `benchmarks/pentest-report.md` was restored after the test run rewrote only run metadata.
- Regression tests added in `tests/feature-suite.test.mjs`: plain prompt feature inference and canonical collections; 13-collection custom suite passes strict padding gate; `app_spec` honors `specTargetLines > 1000` and writes 41 files; non-suite 5000-line target is enforced; generated suite passes its tests; money exact-cent/discount/tax totals and float rejection; audit chain strict timestamp order; CLI flags and stock-receive/stock-adjust; API route table/self-check; `run_tests("node --test test/")` normalization. `tests/spec-step.test.mjs` has a new regression test that bash/install commands are held during spec authoring, then `app_spec` authors the app.

## Remaining blockers / owner action

- **Live route outage is the main blocker.** All 7 attempts exited 124 on the external timeout while waiting for provider routes (`horde`); attempts 4-7 had already generated complete, passing apps. No attempt reached an exit-0 final verified-answer turn because the provider route became unavailable during the model's final review/verification loop, despite `--provider-wait 90` and 540/720 s timeouts. A reliable provider route/key or a healthy Horde slot is needed to get a clean exit-0 live run.
- Model behavior on the keyless Horde pool remains variable: some steps ignored `app_spec` (attempt 2), retried manual scaffolding, or re-authored a mismatched spec after success (attempt 7; existing files were protected). The new shell gate and exact validation repair messages reduce this, but the route is not pin-able.
- No provider/model safety, refusal or censorship logic was changed.

# Finish-line pass — 2026-12-19 (attempts 8-10, kill/resume proof)

## Reproduction (before the finish-line fix)

Attempt 8 ran the same plain prompt in an empty workspace `/tmp/massive/invoice-app/attempt-8` with `/tmp/massive-repro.sh invoice-app 8 "<prompt>" 540` (same CLI flags as attempts 1-7, `--quiet --output-format json`, external `timeout 540`).

- **Exit 124, wall 540 s** (ended 20:08:19 UTC); `.out.json` was **0 bytes** because SIGTERM landed before any final JSON answer.
- `app_spec` authored and expanded the 41-file suite at 20:01 (workspace files mtime 20:01); the run then kept calling the model instead of finishing. Final stderr report: `Outcome: Turn cancelled`, `Steps: 7 tool calls, 8 model calls`, no build report section; the surviving `.termux-code/task-checkpoint-fe7ea001870dc9...` had `stopReason: loop_detected` with 13 tool results / 40 saved modules. The report's "No files changed" came from the later auto-continue window, while the generated suite stayed on disk.
- Independent verification of the attempt-8 workspace after the timeout: **28 source modules, 5032 lines (`wc -l src/*.mjs`), `node --test` 69 pass / 0 fail**, CLI + HTTP smoke passed (values below match the generated suite). The app was already complete and passing; the CLI kept doing extra model work/waiting after tests and smoke had effectively passed, so the external timeout killed it before a clean verified exit.
- Earlier attempts 4-7 showed the second failure mode: after the suite landed, a provider outage during the model's verification/review stage hit the 30-minute outage survivor and waited until the 540/720 s external timeout.

Root causes fixed here:

1. No deterministic local finish after generated-suite expansion: the CLI returned to the model for review/todos/verification and could loop or wait on providers even though the app already passed.
2. Outage waits at the finish/verification stage used the full 30-minute task outage budget instead of a short bounded finish-stage retry.
3. No wall-clock build budget: reaching the external timeout was the only way to stop a spinning build.
4. Task checkpoint carried progress but not an ordered on-disk file plan + landed-module list that survives a kill and resumes without restarting/re-authoring.

## Fixes implemented

- `lib/build-finish.mjs`: `parseBuildTargets` (3000 lines / 20 modules from the plain request), `generatedSuitePresent` (valid `app-spec.json` suite + required modules), `collectBuildStats` (real `wc -l` per module), `verifyGeneratedBuild` (target size -> `node --test` -> CLI smoke -> HTTP smoke), exact smoke values (`WID-100`, invoice 20000/2600/22600, payment balance `$126.00 CAD`, dashboard 22600/2600/12600, CSV header, integrity/audit ok). Child processes strip inherited `NODE_TEST_CONTEXT` so nested test runs report their real counts.
- `bin/termux-code.mjs`: automatic verified finish on the step that `app_spec` expands the suite (and at the start of a resumed step when a generated suite is already on disk): runs local verification, records completed todos/plan, writes `## Build verification` facts and durable state, prints the short final summary and returns `stopReason: verified_answer` with **zero further model calls**. A short/failing build is rejected at the size/tests/smoke gate and keeps the model in the loop for repair.
- `lib/outage.mjs` + turn loop: finish-stage outage survivor (`FINISH_OUTAGE_BUDGET_MS=45000`, `FINISH_OUTAGE_MAX_CYCLES=2`, `FINISH_OUTAGE_MAX_DELAY_MS=10000`). At finish stage (generated suite, spec authored/state generated/verified, or check passed) retries are bounded to 2 cycles / 10 s max delay / 45 s budget; then an honest stop with checkpoint, report error and `finishStageOutage` facts. Normal task outage behavior for earlier stages is unchanged.
- `lib/build-budget.mjs` + `lib/cli-args.mjs` + one-shot turn: `--build-budget <seconds>` / `--wall-budget <seconds>` and `TERMUX_CODE_BUILD_BUDGET_MS`; detected big builds get default **420 s** (`BUILD_BUDGET_DEFAULT_MS`). A deadline timer aborts in-flight completion; the step loop checks the budget before every model/tool step, verifies an already-landed passing suite if present at the deadline, otherwise stops with `stopReason: budget`, `wallBudgetReached`, honest `unverified` reason/next step and checkpoint — never asking for more model work.
- `lib/build-state.mjs`: durable `.termux-code/build-state.json` (atomic owned-file write, redaction, plan, landed modules with real line counts, `next`, phase, targets). Persisted after spec/suite generation and after hand-written big-build write steps; on resume the turn reads it, keeps the plan, logs `[build-state] Resuming from durable build state: ...`, injects the plan/landed list with `Next unfinished module: <path>` and `Do not restart the build or rewrite landed modules`, and auto-verifies a generated suite already on disk.
- `lib/task-report.mjs`: renders `## Build verification` from recorded metrics in the full task report.
- No refusal, censorship, provider/model safety logic was touched; the line/module target and strict padding/test/smoke gates were not weakened.

## Live re-runs on the real default route (fresh empty workspaces)

Runner `/tmp/massive-live.sh invoice-app <attempt> "<prompt>" 480`: same plain prompt, `bin/termux-code.mjs -C /tmp/massive/live/invoice-app/attempt-N --no-update-check --quiet --output-format json --session massive-invoice-app-live-N --allowed-tools app_spec,expand_app_spec,write_file,append_file,edit_file,bash,run_tests,read_file --timeout 35 --provider-wait 90 -n 12 --max-turns 20`, external timeout 480 s (never reached). Each stderr log has UTC timestamps per line and a `[runner] EXIT` line.

| Attempt | Model / provider | Turns (model calls / tool calls) | Wall / exit | Code lines (`wc -l`) | Test result | Smoke values | Result / exact summary |
|---|---|---|---|---|---|---|---|
| 9 | `koboldcpp/gemma-4-31B-it-heretic` / `horde` | 1 turn; 1 model call / 1 tool call (`app_spec(author)` attempt 1) | **27 s / exit 0** | **4978** src across **28** modules | **68 pass / 0 fail** (report 2734 ms; independent `node --test` 68/0) | stock `WID-100` qty10 price10000 taxBps1300; invoice subtotal20000 tax2600 total22600; payment 10000 balance `$126.00 CAD`; dashboard sales22600 tax2600 balance12600; CSV header `id,sku,name,category,quantity,reorderLevel,unitCostCents,unitPriceCents,taxRateBps,active`; integrity ok; audit ok; HTTP smoke ok | **SUCCESS** — `app_spec` expanded 41 files; `[verify] Build verification (after app-spec expanded the generated app)`; `[todos] Marked 4 todo item(s) completed`; stopReason `verified_answer`, verification `passed`, plan 4/4, errors 0. Exact answer: `Done. Built Shop Inventory & Invoicing System: 28 modules, 4978 lines (wc -l); node --test passed (68 tests, 0 failed); smoke passed: ...; HTTP smoke ok. Report: .termux-code/last-report.md` |
| 10 | `koboldcpp/demigod-goliath-120b` / `horde` | 4 turns; 4 model calls / 4 tool calls (2 bash held by spec gate, `app_spec(author)` attempt 2) | **172 s / exit 0** | **5005** src across **28** modules | **69 pass / 0 fail** (report 2628 ms; independent `node --test` 69/0) | same exact values: `WID-100` qty10 price10000 taxBps1300; invoice 20000/2600/22600; payment 10000 balance `$126.00 CAD`; dashboard 22600/2600/12600; CSV header as above; integrity ok; audit ok; HTTP smoke ok | **SUCCESS** — bounded spec repair (bash held twice, validation attempt 2 authored suite); auto verify at 20:34:10; stopReason `verified_answer`, verification `passed`, plan 4/4, errors 0. Exact answer: `Done. Built Complete Inventory and Invoicing System: 28 modules, 5005 lines (wc -l); node --test passed (69 tests, 0 failed); smoke passed: ...; HTTP smoke ok. Report: .termux-code/last-report.md` |

Both successful runs exited 0 **on their own** with printed summaries, real `wc -l` counts > 3000 across 28 modules, passing tests (independently re-run), and passing CLI + HTTP smoke; neither needed another model reply after verification passed.

## Kill and resume proof (live)

`/tmp/kill-resume.sh` started the same plain prompt in fresh workspace `/tmp/massive/live/invoice-app/resume-1` (session `massive-invoice-app-resume1`).

- 20:35:00 UTC start; model needed three `app_spec` validation attempts (first two invalid: reserved `createdAt`/`updatedAt` fields), then authored the suite.
- 20:36:51 UTC: poller saw `.termux-code/build-state.json` with `phase: "generated"` and killed the whole process group (`SIGTERM`). Killed run exit **143**, wall **111 s**, `.out.json` 0 bytes (killed mid-verification). State copied at kill time: `phase: generated`, `plan: 42`, `landed: 42`, `next: null`, `targetLines: 3000`, `minModules: 20`, `specAuthored: true`, landed files totaling 8034 lines (`app-spec.json`, 28 `src/*.mjs`, `src/field-schemas.json`, 10 test files, `README.md`, `package.json`).
- 20:36:52 UTC: reran the same prompt in the same workspace. Startup printed `[task] Same prompt recognized; continuing the existing task, not restarting from zero.`, `[recovery] Found an unfinished task checkpoint (stopped: interrupted)`, and `[build-state] Resuming from durable build state: 42/42 module(s) landed (8034 lines) · next: verify landed build · phase: generated.` It did **not** re-author `app-spec.json` and made **0 model calls** (`completionCalls: 0`, `toolResults: 0`).
- Resume exit **0** in **4 s** (20:36:56 UTC): `[verify] Build verification (from the generated app on disk): running node --test and CLI+HTTP smoke...`; `[todos] Marked 4 todo item(s) completed`; final state `phase: verified`, 42/42 landed; **5014 lines across 28 modules**, `node --test` **69 pass / 0 fail** (2613 ms; independent 69/0), same passing smoke values (invoice 20000/2600/22600, payment balance `$126.00 CAD`, dashboard 22600/2600/12600, CSV header, integrity ok, audit ok).
- Partial-plan next-module proof: regression test `tests/build-finish.test.mjs` writes a build state with plan `src/a.mjs -> src/b.mjs -> src/c.mjs -> test/helpers.test.mjs`, one landed module `src/a.mjs`, starts the turn with a model stub, asserts the model receives `Next unfinished module: src/b.mjs`, writes `src/b.mjs`, and asserts the on-disk state advances to `next: src/c.mjs` while `src/a.mjs` stays intact.

## Tests

- Focused changed-module tests: `node --test tests/build-finish.test.mjs tests/outage.test.mjs tests/finish-conclusion.test.mjs tests/cli-args.test.mjs tests/cli-once.test.mjs tests/feature-suite.test.mjs` -> **132 tests, 36 suites, 132 pass / 0 fail** (65.5 s).
- New `tests/build-finish.test.mjs` covers: target parsing; short-build size gate rejection; full generated app verification values; automatic verified finish at 1 model call with completed todos, report `## Build verification`, `verified` state and cleared checkpoint; zero-model-call resume of an existing generated suite; finish-stage outage bounded at 2 cycles / 10 s delays / 45 s budget with honest report; survivor finish-stage policy; budget resolution/CLI flags; wall-budget stop with zero model calls and honest status; build-state roundtrip/merge/next/resume note; resumed turn starting at the next unfinished module and recording the new landed module.
- Full `npm test` (now includes `tests/build-finish.test.mjs` in the test script): **2987 tests, 486 suites, 2987 pass / 0 fail** (duration 389.0 s, exit 0). `benchmarks/pentest-report.md` was restored after the test run rewrote only run metadata.

## Remaining blockers / owner action

- None for the finish line: attempts 9 and 10 ended exit 0 with printed summaries and verified builds, and the live kill/resume run continued from durable state with zero model calls. Keyless Horde route latency/availability still varies by attempt (27 s to 172 s here; attempts 10 and resume show small-model validation repairs), which is a provider variance, not a hang: the 420 s default wall budget and bounded 45 s finish-stage outage stop now end runs honestly before an external timeout.
