# Termux Code elevation baseline

Measured 2026-12-22 UTC on `main`, starting head `74ed02661aa2cceed6fc8ae1132af24364b51c7a`.
No npm dependencies are installed for the CLI test suite. Node is v24.22.1.

## Test suite

Command: `npm test` (the explicit file list in `package.json`; `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9` for tests).

Last full run before this slice (`74ed026`): **3,193 tests, 3,192 pass, 1 fail**. The failure was the timing-sensitive `tests/cli-once.test.mjs` budget test; it passed standalone 53/53.

After this slice: **3,195 tests, 3,195 pass, 0 fail, 524 suites**. Pasted raw tail:

```text
ℹ tests 3195
ℹ suites 524
ℹ pass 3195
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 576065.858655
EXIT:0
```

## Real zero-key 100k HookWatch run

Prompt: `benchmarks/hookwatch-prompt-100k.txt`, 101,025 characters, SHA-256
`e17fcded9994a67f519c1ac9de838d75dc6b1f18e2c8974cf38895d9c673683f`.

| Run | PASS | PARTIAL | FAIL | Runner timeouts | Prompt kept |
| --- | ---: | ---: | ---: | ---: | --- |
| Before this job (`23f8c03` run) | 0 | 12 | 6 | 6 | true on 12 JSON replies; 6 no JSON |
| Regenerated (`74ed026`, 2026-12-22T01:17:27Z to 01:32:30Z) | 0 | 8 | 10 | 0 | true on all 18 |

The regenerated run printed final JSON for every model and its missing-deliverable messages name
`hookwatch/RESEARCH.md`, `hookwatch/package.json`, `hookwatch/server.mjs`,
`hookwatch/bin/hookwatch.js`, `hookwatch/index.html`, `hookwatch/test/hookwatch.test.mjs`,
`hookwatch/README.md` — never the old root-relative `index.html` / `bin/hookwatch.js`.

Best deliverable score in the regenerated run was 10/14 checks (G4-MeroMero, GLM-Steam).
The main blockers are provider wait limits, invalid tool calls, empty replies and unfinished
deliverables/tests. No model reached PASS.

## Focused checks in this slice

- `node --test tests/money.test.mjs tests/money-hardening.test.mjs tests/cc-script.test.mjs tests/exchange.test.mjs tests/money-report-check.test.mjs tests/failover.test.mjs tests/task-checkpoint.test.mjs`
  → 251 tests, 250 pass, 1 fail, then the one failure (missing gas label forwarding in `withdrawPrep`) was fixed; `tests/exchange.test.mjs` → 8 pass, 0 fail.
- `node --test tests/errors.test.mjs tests/slice-e.test.mjs` → 84 pass, 0 fail.
- Real 100k zero-key budget check with `--build-budget 25`: exited in 26s with final JSON,
  `originalPromptPreserved:true`, 101,025 input chars, outcome `budget`, no external kill.
