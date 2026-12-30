# Whole-app sweep fixes (2026-12-27)

Source sweep: `benchmarks/termux-code-run-whole-app-2026-12-27.md` (run at `47a8706`). Work was done on top of `main` at `da85133`, keyless only, with `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`. No refusal, safety or provider-censorship logic was touched, and no y/N gates were added.

## 1. `/vault show <name>` crash

- **Before:** `/vault show foo` threw `TypeError: vault(...).kindOf is not a function`, printed the generic request-failed line, and exited the REPL with status 1. `handleSecretAsk` called the same missing method.
- **Fix:** Added `SecretsVault.kindOf(name)` in `lib/secrets-vault.mjs`: resolves loose names and returns the stored entry kind, or `'secret'` when the name is missing. Both `handleSecretCommand` and `handleSecretAsk` now use it; card masking works again.
- **After check:** Real PTY session (temp HOME and workspace): `/vault add foo` → hidden `secretvalue123` → `Saved as foo in your vault.` → `/vault show foo` prints `secretvalue123`; `/vault show missing` prints `No secret named "missing". /vault list shows the names.`; the REPL stays alive through the next commands and `/exit` returns 0. No `TypeError` or `Unknown command`.
- **Regression tests:** `tests/whole-app-sweep-2026-12-27.test.mjs` — `SecretsVault.kindOf returns the stored kind and defaults missing names to secret` and the PTY test above.

## 2. `tests/app-gen.test.mjs` false pass + 3 hidden defects

- **Before:** Sweep run at `47a8706` generated an app whose own suite was 16/19 (3 failed: no `export` command, `/jobs/search` shadowed by `/jobs/:id`, no `/reports/summary`). The repo test still passed because `execFile('node', ['--test'])` inherited `NODE_TEST_CONTEXT=child-v8`; Node printed `node:test run() is being called recursively ... skipping running files` and exited 0 without running tests. At current `main` before this fix, the test template skipped those three checks instead of failing, and raw specs still had no export command, ordered search route or summary route.
- **Fix:** `tests/app-gen.test.mjs` now strips `NODE_TEST_CONTEXT` and all `NODE_TEST_*` variables for nested runs and fails if the inner run reports zero tests in its `ℹ tests N` summary. `normalizeSpecSurface` in `lib/app-gen/generate.mjs` adds the missing `export` command, adds `GET /<primary>/search` before `GET /<primary>/:id`, and adds `GET /reports/summary` on the effective generated spec.
- **After check:** Raw spec from `tests/app-gen.test.mjs` now generates 19 checks; `node --test` inside the generated app reports `tests 19, pass 19, fail 0` (the repo test asserts `total >= 19`). Direct repo test runs:
  - `node --test tests/app-gen.test.mjs`: 16 tests, 16 pass, 0 fail, exit 0.
  - `NODE_TEST_CONTEXT=child-v8 node tests/app-gen.test.mjs`: exit 0, inner suites run with the scrubbed env (16 tests, 16 pass).
  - A forced zero-summary run (`NODE_TEST_CONTEXT=child-v8` passed to the inner runner) is rejected with `inner suite ran zero tests`.
- **Regression tests:** `tests/app-gen.test.mjs` — `generated app on disk passes its own suite`, `raw full spec gets export, search before :id, and reports summary`, and `nested test env is scrubbed and a zero-test inner run fails`.

## 3. `run --headless` success with empty answer

- **Before:** `termux-code run "Reply with the single word: ok" --headless --max-turns 1` could emit `type:"result", subtype:"success", is_error:false, ok:true, answer:""` while exiting 1. A real answer-only plain-chat turn also had `completionState:"partial"` (`0 unmet requirements`) and exited 1 in run-tracking mode.
- **Fix:** `bin/termux-code.mjs` treats an empty or whitespace-only answer as failure (`ok` false), emits `subtype:"error"`, `is_error:true`, `answer:null`, and error `the run ended without an answer`. Run-tracking results use the same exit-code decision as the process. A pure text answer with zero unmet requirements (`model_answer`) now exits 0 as a real answer.
- **After check:** Stubbed empty answer (`tests/cli-once.test.mjs`): exit 1; result fields `ok:false`, `subtype:"error"`, `is_error:true`, `answer:null`, `error:"the run ended without an answer"`. Stubbed real answer (`FINAL`): exit 0; `ok:true`, `subtype:"success"`, `is_error:false`, `answer:FINAL.text`, `error:null`.
- **Regression tests:** `tests/cli-once.test.mjs` — `run --headless never reports an empty answer as success` and `run --headless keeps a real answer as success with exit 0`.

## 4. `/browser` vs `/bro`, bad Bro URL, literal `\n`

- **Before (sweep at `47a8706`):** `input.startsWith('/bro')` caught `/browser`, set `broBaseUrl="wser"`, and `/bro` messages used `\\n` so they printed a literal `\n`.
- **State at current `main` before this task:** The longest-match `matchSlashCommand` handler (with the `/bro` vs `/browser` boundary), `validBroUrl` validation, and real newline escapes were already in the tree from earlier commits after the sweep (`8b6ba00` / `e431ed4`). I found no remaining `/bro` prefix path in the help list, alias table or completion code; the only `/bro` parser is the shared `matchSlashCommand(input, ['/bro-code', '/bro'])` call.
- **Fix / verification:** No product code change was needed for this item at current `main`; added regression coverage so a later prefix/escape change fails.
- **After check:** PTY session: `/browser` opens the `browser access` box; `/bro not-a-url` prints `Bro URL must be an http:// or https:// URL. Nothing saved.` and writes no `broBaseUrl`/`wser` to config; `/bro` prints `No Bro gateway set.` with real line breaks (no literal `\n`); `/bro-code` still parses as its own command.
- **Regression tests:** `tests/whole-app-sweep-2026-12-27.test.mjs` — `/browser is not matched as /bro; Bro URL validation refuses garbage` and the combined PTY test.

## 5. `/stop` at idle and `/tasks` mid-task

- **Before:** `/stop` at idle and `/tasks` while a task ran both printed `Unknown command. /help for the list.`
- **Fix:** `bin/termux-code.mjs` adds one shared `showTasks(rest)` helper used by idle `/tasks` and `handleMidTaskSlash` `/tasks`. While a turn is running it adds `main task: running (use /stop to stop it)`. Idle `/stop` now prints `Nothing is running right now.`; mid-task `/stop` keeps the existing interrupt path.
- **After check:** PTY idle session: `/stop` prints `Nothing is running right now.`; `/tasks` prints the empty tasks box. PTY mid-task session with a delayed stub gateway: `/tasks` during the run prints the tasks box with `main task: running (use /stop to stop it)`, then `/stop` prints `[interrupt] stopping this turn; session kept.`; no `Unknown command`.
- **Regression tests:** `tests/whole-app-sweep-2026-12-27.test.mjs` — combined PTY test and `PTY mid-task /tasks lists the running task instead of Unknown command`.

## 6. `lib/frontier.mjs` could not be imported alone

- **Before:** `node --input-type=module -e "await import('./lib/frontier.mjs')"` failed with `ReferenceError: Cannot access 'FRONTIER_SCHEMA' before initialization` at `lib/tools.mjs:427`. The cycle was `frontier → web → context → text-tools → tools → frontier`.
- **Fix:** Moved `normalizeHttpUrl` to `lib/net-guard.mjs` and re-exported it from `lib/web.mjs`. `lib/frontier.mjs` now imports `normalizeHttpUrl` from `lib/net-guard.mjs`, so it no longer pulls in `web → context → tools`.
- **After check:** The direct import command now exits 0 with `frontier import OK`; the module sweep imports all 283 files under `lib/` in separate fresh processes; only the 27 text-template fragments under `lib/app-gen/feature-templates/` fail, as expected.
- **Regression tests:** `tests/module-imports-2026-12-27.test.mjs` — `every lib module imports alone; only template fragments may fail` and `lib/frontier.mjs imports alone (circular import broken)`.

## 7. Dead module cleanup and expected-failure allowlist

- Removed `lib/app-gen/spec-from-prompt.mjs` (5-line compatibility re-export, no callers in `bin/`, `lib/`, `tests/`, `scripts/` or `package.json`).
- `tests/module-imports-2026-12-27.test.mjs` carries the short expected-failure allowlist `EXPECTED_IMPORT_FAILURES = ['lib/app-gen/feature-templates/']`; any other module import failure fails the test.

## Checks run

- Focused: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test tests/cli-once.test.mjs tests/whole-app-sweep-2026-12-27.test.mjs tests/module-imports-2026-12-27.test.mjs tests/app-gen.test.mjs` → `tests 80, pass 80, fail 0`.
- App-gen direct runs with and without `NODE_TEST_CONTEXT=child-v8` set → exit 0 both ways; direct summary `tests 16, pass 16, fail 0`.
- Full suite: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` → `tests 4822, pass 4822, fail 0`, `EXIT=0`, duration 470850 ms.
- New tests are registered in `package.json` `testFiles`: `tests/whole-app-sweep-2026-12-27.test.mjs`, `tests/module-imports-2026-12-27.test.mjs`.
- PTY re-check was done through the real CLI in temp HOME/workspace: one session covered `/vault show foo`, `/vault show missing`, `/stop`, `/tasks`, `/bro not-a-url`, `/bro`, `/browser`, `/exit`; a second session covered mid-task `/tasks` and `/stop`.
