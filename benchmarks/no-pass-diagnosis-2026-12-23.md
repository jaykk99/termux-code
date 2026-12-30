# HookWatch 100k no-PASS diagnosis — 2026-12-23

Base: `main` at `55a4768ae58e70b23660de457a7690f8b829a988` (pulled and confirmed before work). Scope: keyless routes only, no signup, no approval prompts, no refusal/censorship/provider safety changes. No PASS is claimed for a partial run.

## Part 1 — Diagnosis from real artifacts

Old run root: `/tmp/hookwatch-live-1798016267201`.

### Best model: `freeai/free-ai` (raw 9/11 core)

Artifacts:
- `/tmp/hookwatch-live-1798016267201/freeai__free-ai/.termux-code/runs/run-20261223085748-501495/audit.jsonl`
- `/tmp/hookwatch-live-1798016267201/freeai__free-ai/.termux-code/runs/run-20261223085750-7319e4d9/errors.json`
- Workspace files: real dark `index.html` (91 lines), but `server.mjs` 16 lines settlement `ledgerserver/settleserver`, `bin/hookwatch.js` 8 lines importing nonexistent `createServer`, `test/hookwatch.test.mjs` 90-line custom runner importing `createServer`, `README.md` / `RESEARCH.md` settlement text, `REPO.md` HookWatch prose.

Failing core checks (raw 9/11; 2 failed):
1. `HMAC verification` — assertion `hasText(/createHmac|timingSafeEqual/i)` returned false; no file contained either symbol.
2. `SSRF guard / ssrf_blocked` — assertion `hasText(/ssrf_blocked|169\.254|isPrivate|private.*ip|blocked/i)` returned false; no file matched.

The other 7 core checks passed on loose text matching, not real implementation: route/http matched `REPO.md`/test/bin, persistence matched `REPO.md`, hash matched `index.html`, replay matched docs/test/index/package, CLI matched its filename, and test file matched its filename.

Grader-style test command: `HOOKWATCH_ALLOW_PRIVATE='' CI=1 npm test` (exit 1):
```
SyntaxError: The requested module '../server.mjs' does not provide an export named 'createServer'
```
at `test/hookwatch.test.mjs:1`; test summary `tests 1 / pass 0 / fail 1`; quotes `{expected:3,found:0,ok:false}`. Direct `smokeGeneratedApp`: `{"ok":false,"reason":"Server did not become ready on its assigned loopback port"}`. The original run ended `PARTIAL` exit 143 at the 900 s timeout.

Classification:
- **Our harness/prompt wrong:** `runModuleSwarm` hardcoded settlement-ledger prompts and overwrote HookWatch files (`[module-swarm] ... 5 module(s) to fill, plan 7`), landing settlement `test/hookwatch.test.mjs`, `bin/hookwatch.js`, `README.md`, `RESEARCH.md`, and 16-line `server.mjs`; auto-continue at 30/30 steps re-ran the swarm and overwrote again. Also our prompt allowed any test runner while the finish gate/grader require `node:test`, so the model wrote a custom `runTests` runner (`Results: N passed`, `process.exit`). Our evidence checks were loose and scored settlement/docs text as HookWatch implementation.
- **Model output genuinely wrong:** even apart from injected files, the final `test/hookwatch.test.mjs` imported a nonexistent export, `bin/hookwatch.js` imported a missing `createServer`, and the final deliverables were incomplete/broken.

### Horde model: `horde/koboldcpp/RPBizkit-Gemma4-v2-26B-A4B` (raw 5/11 core)

Artifacts:
- `/tmp/hookwatch-live-1798016267201/horde__koboldcpp_RPBizkit-Gemma4-v2-26B-A4B/.termux-code/runs/run-20261223085748-0d588e/audit.jsonl`
- `/tmp/hookwatch-live-1798016267201/horde__koboldcpp_RPBizkit-Gemma4-v2-26B-A4B/.termux-code/runs/run-20261223085750-61002a78/errors.json`
- Workspace files: `server.mjs` 26 lines settlement, `bin/hookwatch.js` 48 lines settlement, `test/hookwatch.test.mjs` 25 lines settlement export, `README.md` / `RESEARCH.md` settlement, `package.json` deps `express`/`better-sqlite3`, no `index.html`.

Failing core checks (raw 5/11; 6 failed):
- `server / POST /hook/:source` — route regex no match; http regex true only from `package.json` `"express"`.
- `local persistence` — first regex true only from `package.json` `"better-sqlite3"`; second `/sha256|createHash/` false.
- `HMAC verification` — no match.
- `replay + retry/backoff` — both `/replay/` and retry regex false.
- `SSRF guard / ssrf_blocked` — no match.
- `dark web UI` — no `.html` file.

Raw CLI/test checks passed falsely via filenames only.

Grader-style test command: `HOOKWATCH_ALLOW_PRIVATE='' CI=1 npm test` (exit 0):
```
ℹ tests 1
ℹ pass 1
ℹ fail 0
```
This was a settlement module executing as one passing file with no HookWatch tests; quotes `0/3`; direct smoke `Server did not become ready on its assigned loopback port`. Original run `PARTIAL` exit 143 at 900 s.

Classification:
- **Our harness/prompt wrong:** initial swarm landed 5 settlement files in the HookWatch workspace (`[module-swarm]` log); our loose evidence checks scored filenames/deps/docs as implementation.
- **Model output genuinely wrong:** the model only wrote `hookwatch/package.json` at 09:02, repeatedly emitted invalid unknown tool `hookwatch`, and never wrote the server, UI, tests, README, or RESEARCH. Settlement injection was our fault; the model's own output was still incomplete.

When re-inspected with the fixed source-only inspector, the old freeai workspace scores **2/11 core** (folder + dark web UI) and the old RPBizkit workspace scores **1/11 core** (folder only), confirming the old 9/11 and 5/11 were inflated by our loose checks.

## Part 2 — Fixes that were ours

1. **Gated module swarm to settlement-ledger module builds** (`lib/module-swarm.mjs`, `bin/termux-code.mjs`): `moduleSwarmApplies(prompt)` requires a settlement ledger + toolkit/modules/policy prompt and excludes HookWatch/webhook capture. `runModuleSwarm` is a no-op for other tasks. Regression tests in `tests/module-swarm.test.mjs`.
2. **Made HookWatch evidence checks source-only and honest** (`benchmarks/hookwatch-evidence.mjs`): server route, persistence, HMAC, replay/retry, SSRF, CLI, test file, docs, UI, and canaries are checked in implementation files, not docs/filenames/package dependency names. Exact final-answer canary quotes are accepted only in RESEARCH.md or the final answer. Added `smokeLaunchCandidates` and `smokeGeneratedApp` loop for CLI (`bin/hookwatch.js serve --host 127.0.0.1 --port`), package bin, `server.mjs`/`server.js`/`src/server`, and package `scripts.start`; an app that cannot become ready fails honestly. Regression tests in `benchmarks/hookwatch-evidence.test.mjs` (settlement placeholders score near zero, real minimal app passes, CLI entrypoint smoke passes, broken CLI fails).
3. **Fixed the prompt test contract and regenerated the 100k prompt** (`benchmarks/run-hookwatch-live.mjs`, `benchmarks/hookwatch-prompt-100k.txt`): tests must use Node's built-in runner (`node:test` + `assert`, `npm test` = `node --test`); other runners are forbidden. New prompt: 101,295 characters, SHA-256 `8da80032b2423c9c11ddf856eb6019bb2e8a081d6f5db1b83a582df6feb34ea0` (old: 101,025 chars, SHA-256 `e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`).
4. **Allowed repair of a landed module that is blocked or syntax-invalid** (`bin/termux-code.mjs`): the durable-resume gate still holds rewrites of valid landed files, but a file in the still-blocked phase or a `.js/.mjs/.cjs` file that fails `node --check` is a repair target; edits and reads are allowed so the model can fix it. Regression test in `tests/recovery-roundtrip.test.mjs` (`a landed module with a syntax error can be repaired while later modules are missing`): broken `src/a.mjs` is repaired, valid landed `src/b.mjs` is still held.
5. **Stopped successful write diffs from becoming open path errors** (`lib/run-errors.mjs`): a successful `write_file` result includes a unified diff of written code; `ENOENT` inside a catch block was classified as an open `APP_PATH_ERROR: path not found`. Successful write/append/edit/patch results now skip diff scanning; `Looks incomplete` becomes a harmless warning and the syntax check/tests decide. Regression tests in `tests/run-never-stops.test.mjs` cover `ENOENT` in a write diff and the incomplete warning.

Focused checks after fixes:
`node --test tests/run-never-stops.test.mjs tests/recovery-roundtrip.test.mjs tests/build-state-79.test.mjs tests/module-swarm.test.mjs benchmarks/hookwatch-evidence.test.mjs tests/hookwatch-lite-phases.test.mjs tests/hookwatch-100k.test.mjs`
Result: tests 56, suites 5, pass 56, fail 0.

No check was weakened: source-only inspection scores settlement placeholders near zero and still requires real implementation symbols, file content, passing tests, canary quotes, and a reachable loopback smoke.

## Part 3 — One fixed keyless proof run

One fixed keyless model (`freeai/free-ai`) was re-run on the regenerated 100k prompt (101,295 chars, SHA-256 `8da80032b2423c9c11ddf856eb6019bb2e8a081d6f5db1b83a582df6feb34ea0`) with the fixed harness, workspace `/tmp/hookwatch-live-1798020438739/freeai__free-ai`, child timeout 780,000 ms. Real route only; no stubs.

| | Before fix (old freeai run) | After fix (new proof run) |
| --- | --- | --- |
| Raw / fixed-inspector core checks | raw 9/11 inflated; fixed source-only inspector **2/11** | **9/11** true source-only core (12/14 checks) |
| Result and exit | PARTIAL, exit 143 (900 s cap) | PARTIAL, exit 143 (SIGTERM at 780 s cap; 786,837 ms) |
| Files | settlement `server.mjs` 16 lines, settlement tests/README/RESEARCH, real `index.html` | real `server.mjs` 315 lines (11,375 bytes), `bin/hookwatch.js` 2,212 bytes, `index.html` 3,943 bytes, `test/hookwatch.test.mjs` 6,199 bytes, `package.json`; **no settlement files** |
| Test file | `test/hookwatch.test.mjs` custom runner importing missing `createServer` | real `node:test` file with 9 tests; grader-style `HOOKWATCH_ALLOW_PRIVATE='' CI=1 npm test` exit 1: **1 pass, 8 fail** |
| Smoke | fail: server did not become ready | fail: `Server did not become ready on its assigned loopback port (server.mjs exit 0)` |
| Canary quotes | 0/3 | 0/3 (`RESEARCH.md` not written; `expected:3, found:0`) |

Core checks that passed in the proof: HookWatch folder, server route, local persistence, HMAC verification, replay + retry/backoff, SSRF guard / `ssrf_blocked`, dark web UI, CLI entrypoint, test file. Core checks that failed: `RESEARCH.md`, `README.md`. `bin/hookwatch.js serve` ignored the `--host`/`--port` flags and read `PORT` with default 3000, so the independent smoke could not reach the assigned loopback port; the server module only exports `createServer` and exits 0 when launched directly.

Remaining reason (honest, not PASS): the model still produced genuinely wrong output. `server.mjs` line 199 compares `pathname === '/hook/:source'` literally instead of matching a dynamic source, so `/hook/demo` returns 404 and the model's own tests fail 8/9 (`actual: 404, expected: 201/413`); the CLI ignored the required flags; the model never edited the server after the phase gate showed P2 blocked, then wrote `/hook`-literal tests and ran manual smoke probes until the 780 s cap stopped it before README and RESEARCH. Free AI also had one busy/unclassified failure and the final turns fell back to `horde/koboldcpp/gemma-4-31B-it-heretic` (`[chain] freeai: unclassified error · 4.5s`). No settlement files were injected and no `[module-swarm]` overwrite occurred. Successful write diffs containing `ENOENT` did not create open path errors in the new run's error scan.

## Part 4 — Fixed A–J checks in docs

Added `docs/AJ-REAL-CHECKS.md` with the single fixed A–J definition for future money/reliability runs:
- **A–D:** live money workflow reports (wallet balance, swap quote, transfer plan, fiat conversion) via exact `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node benchmarks/run-money-live.mjs --case 26|27|28|29 --timeout 900 --report ... --json ...` commands, with independent Python `decimal.Decimal` pass rules.
- **E–J:** embedded exact `node --input-type=module <<'NODE'` commands with assertions for card-to-crypto live ranking, EIP-55 valid/tampered validation, read-only on-chain address check, mainnet refusal + ignored model token + owner-context unsigned preview, Sepolia unlimited-approval warning, and fake tx-hash unverified receipt never `live`.

Fixtures use only public test data: public EIP-55 example addresses, a fake tx hash, a Sepolia testnet preview, and a temporary receipts directory. No real secret, private key, seed phrase, card number, or wallet is used. E, G, F, H, I, J were validated locally earlier in this job (E/G live network, F/H/I/J offline pass); A–D were documented and not live-run in this job.

## Full suite

Command: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`
Result: exit 0; tests 3427, suites 548, pass 3427, fail 0, cancelled 0, skipped 0, todo 0; duration 1,258,040 ms. The suite regenerated `benchmarks/pentest-report.md` metadata only (date and ephemeral ports); that file was reverted as required, not committed.
