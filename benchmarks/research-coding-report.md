# Prompt 06 report: 102,550-character research-and-coding task

Date: 2026-12-20 (UTC).
Route: the CLI's live default route (free Horde pool, keyless `venice-guest` only as fallback).
Workspace for every live run: a new empty temporary directory under `/tmp/tc-big-06-*`.

## Result

**0 of 6 recorded live attempts passed.** Four distinct real models were tried:
`koboldcpp/demigod-goliath-120b`, `aphrodite/TheDrummer/Skyfall-31B-v4.2`,
`Qwen/Qwen4-35B-A3B`, and `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3`. Every
attempt received and staged the exact 102,550
characters and kept the full prompt on disk, but none produced the research
report and the multi-file `standards-kit` that pass the independent verifier.

The runner, finish gate, and prompt excerpt were fixed from the observed
failure classes. A correct reference deliverable (`/tmp/fixture06`) is accepted
by the verifier (`verified: true`, 1,234 independent probes, 6/6 live pages),
but that fixture is a local verification fixture, not a live-model pass.

## Prompt

- Path: `benchmarks/big-prompts/prompts/06-research-coding-kit.txt`
- Characters / bytes: 102,550 / 102,550
- SHA-256: `3c9ce22fa09712adbbeffee3f1e0f2b4b10fd399fb23e8db66e5845094d481a0`
- Manifest: `benchmarks/big-prompts/manifest.json` (`maxTurns: 64`)
- Expected checks: `benchmarks/big-prompts/expected.json`
- Generator: `benchmarks/big-prompts/build-06.mjs`

The prompt asks for six live RFC sources, each with three source-specific
questions that must be answered from the fetched page and cited with its
publication month/year:

| RFC | Published | URL |
| --- | --- | --- |
| RFC 7636 (PKCE) | September 2015 | https://www.rfc-editor.org/rfc/rfc7636.txt |
| RFC 4648 (Base16/32/64) | October 2006 | https://www.rfc-editor.org/rfc/rfc4648.txt |
| RFC 8259 (JSON) | December 2017 | https://www.rfc-editor.org/rfc/rfc8259.txt |
| RFC 3339 (Date/Time) | July 2002 | https://www.rfc-editor.org/rfc/rfc3339.txt |
| RFC 9111 (HTTP Caching) | June 2022 | https://www.rfc-editor.org/rfc/rfc9111.txt |
| RFC 9112 (HTTP/1.1) | June 2022 | https://www.rfc-editor.org/rfc/rfc9112.txt |

The coding deliverable is a Node ES-module `standards-kit` with 10 named
files: `research.md`, `package.json`, `src/base64url.mjs`, `src/pkce.mjs`,
`src/datetime.mjs`, `src/json.mjs`, `src/cache.mjs`, `src/http.mjs`,
`src/cli.mjs`, and `test/standards.test.mjs`. Sections S02–S03 and S07–S13
specify exact APIs, vectors, and CLI cases; the prompt ends with acceptance
criteria that require the whole contract.

The prompt is 102,550 characters because the full spec, vector tables, source
ledger, and repeated acceptance requirements matter. JSON string escapes every
18 characters are used for mixed-case digit vectors so the local secret scanner
does not redact the prompt staging file (`detectSecrets`: 0 found, 0 unsure).

## Independent verifier (`verifyResearchCoding`)

`benchmarks/big-prompts/run-big-prompts.mjs` verifies a live workspace against
the prompt, not just process exit 0:

1. Every named deliverable exists and `package.json` has ESM/test shape.
2. `npm test` exits 0 with at least 15 passing tests.
3. `research.md` has the exact six source URLs, six sections, correct header
   publication dates, and the expected fact regexes, with no extra URLs.
4. Live fetch check: all six source URL pages are fetched and expected snippets
   are present (6/6).
5. CLI stderr contains `fetch_url(host/path)` evidence for the six sources.
6. An independent Node probe imports/executes every expected vector table
   (base64url, PKCE S256, date/time, JSON, cache, HTTP) and runs the CLI with
   `spawnSync` cases.
7. Staged input is compared byte-for-byte with the prompt file; compaction must
   keep the original prompt pinned.

A runner `pass` requires CLI exit 0 **and** `deliverable.verified === true`.

## Attempts

| # | Model / provider | Turns | Wall time | Exit | Prompt staging / compaction | Concrete check result |
| --- | --- | ---: | ---: | ---: | --- | --- |
| 1 | `koboldcpp/demigod-goliath-120b` / horde | 3 | 427.5 s (7m07s) | 1 | 102,550 received; `stagedExact: true`; no compaction | **error** — `interrupted/provider_wait_limit: Provider wait limit reached`; no deliverables written |
| 2 | `aphrodite/TheDrummer/Skyfall-31B-v4.2` / horde | 13 | 977.9 s (16m18s) | 0 | 102,550 received; `stagedExact: true`; compaction 1, prompt intact | **fail** — missing `package.json`, all six `src/*.mjs`, `src/cli.mjs`, `test/standards.test.mjs`; only `research.md` 945 bytes with one RFC 7636 section and the wrong questions; CLI falsely concluded verified before the fix |
| 3 | `koboldcpp/demigod-goliath-120b` / horde | 2 | 361.8 s (6m02s) | 1 | 102,550 received; `stagedExact: true`; no compaction | **error** — `interrupted/provider_wait_limit: Provider wait limit reached`; no deliverables written |
| 4 | `Qwen/Qwen4-35B-A3B` / horde | 20 | 1800.9 s (30m01s) | 1 | 102,550 received; `stagedExact: true`; compaction 2, prompt intact | **error** — build wall-clock budget 30m reached; wrote only `research.md` (3,262 bytes, wrong dates/facts/questions) and `package.json`; eight coding files missing |
| 5 | `aphrodite/TheDrummer/Skyfall-31B-v4.2` / horde | 9 | 1478.8 s (24m39s) | 1 | 102,550 received; `stagedExact: true`; compaction 2, prompt intact | **error** — `interrupted/provider_wait_limit: Provider wait limit reached`; only a 3-byte `...` `research.md`; nine files missing |
| 6 | `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` / horde | 18 | 1800.7 s (30m01s) | 1 | 102,550 received; `stagedExact: true`; compaction 2, prompt intact | **error** — build wall-clock budget 30m reached; only `research.md` 362 bytes (wrong dates/facts/questions); nine files missing |

Raw runner records for the six attempts are in
`benchmarks/big-prompts/results/06-attempt-01.json` through
`06-attempt-06.json`.

### Attempt details

- **Attempts 1 and 3 (`demigod-goliath-120b`)**: Horde queue congestion left
  the job waiting; the 300 s provider wait limit ended the CLI with exit 1
  before any file was written. The input was staged exactly at
  `.termux-code/prompts/<sha256>.txt`.
- **Attempt 2 (`Skyfall-31B-v4.2`)**: the model did fetch all six RFC pages
  (stderr shows HTTP 200 page content for each), but wrote only one
  `research.md` section, answered invented generic questions instead of the
  ledger's three questions, and hit `RESEARCH_REPEAT` on repeated fetches. At
  the 10-call research cap, the old research-only fast path concluded
  `verified_answer` without checking the nine other deliverables. This was a
  real bug and is fixed in `9f70d6e`: both research-only verified paths now run
  the full deterministic finish gate and refuse to conclude verified while any
  named deliverable is missing.
- **Attempt 4 (`Qwen/Qwen4-35B-A3B`)**: slow model turns consumed the 1,800 s
  build budget (20 turns). It wrote a `research.md` with wrong publication
  dates and invented facts and a minimal `package.json`, but no source modules,
  CLI, or tests. This exposed that the wrong RFC dates were not rejected and
  that the small-context prompt excerpt did not name the source questions;
  both are fixed in `9f70d6e` and `fb4bac4`.
- **Attempt 5 (`Skyfall-31B-v4.2`)**: the model wrote a 3-byte placeholder
  `research.md` early, repeated steps, and ended at the provider wait limit
  after 24m39s. Staging and compaction preserved the full prompt.
- **Attempt 6 (`GLM-Steam-320B...`)**: run after the excerpt/finish-gate fixes.
  The model wrote a 362-byte `research.md` with a wrong RFC 7636 date
  (October 2015), wrong verifier bounds, and invented method/fact answers,
  then made no further file changes through 18 turns until the 30m build
  budget ended the run. Staging was exact and both compactions kept the prompt
  pinned. This confirms the fixed gates do not turn a one-file hallucination
  into a pass; it is an honest error (budget), not a pass.

## Fixes made from the failures

Commits on `main` for this round (in addition to earlier huge-prompt work):

- `c914d53` — add prompt 06, its live verifier, deterministic finish gates,
  manifest/expected entries, and tests. Existing five prompt files are
  unchanged.
- `6812c60` — keep prompt 06 vectors exact without tripping local secret
  redaction (escaped JSON literals; staging is now exact 102,550 characters).
- `9f70d6e` — stop research-cap and research-gate paths from skipping missing
  deliverables; reject wrong RFC publication dates with `wrong-source-date`.
  Tests cover both.
- `fb4bac4` — put compact per-source questions in the pinned prompt excerpt
  while keeping the reference under the Horde 70% cap; test that the questions
  survive without the answers.

No refusal, censorship, provider-safety, or model-safety logic was changed.
No fake or stub model was used for live attempts.

## Tests

- Focused `node --test tests/big-prompt.test.mjs tests/finish-checks.test.mjs tests/research-verify-stall.test.mjs`:
  **43 tests, 0 failures** after the final prompt-excerpt change.
- Full suite with `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`:
  **3,088 tests, 3,088 pass, 0 fail, exit 0** (duration 404 s, 2026-12-20
  17:07 UTC). `benchmarks/pentest-report.md` was restored after the suite
  rewrote its run metadata.

## What still blocks a live pass

1. **Free Horde congestion and the 300 s provider wait limit.** Three of six
   attempts ended with `provider_wait_limit` while queued or waiting for a
   worker; two more ended at the 30-minute build budget because each turn took
   minutes. A stable route or provider key with lower latency is needed for a
   large model to finish all ten files in one run.
2. **Weak keyless models.** The free pool models that answered either
   fabricated RFC dates/facts from memory or ignored the ledger questions and
   stopped after one file. Stronger real models, or provider keys for them, are
   required to test whether the prompt itself is comfortably solvable live.
3. **No live pass yet.** The verifier and finish gate are ready and tested;
   the honest current score for prompt 06 is 0/6 live attempts passing. Re-run
   on a stronger default route with:

```sh
cat benchmarks/big-prompts/prompts/06-research-coding-kit.txt | \
  node bin/termux-code.mjs --json --verbose --max-turns 64 --timeout 1860 --build-budget 1800
```

or with the runner:

```sh
node benchmarks/big-prompts/run-big-prompts.mjs --out /tmp/big-research-next --only 06 --concurrency 1
```

## Live continuation on the default keyless route (attempts 07–08, 2026-12-20 17:30–00:10 UTC)

After the first six attempts, the huge-prompt runner was changed to keep the
same workspace and checkpoint across chunks, inject the next missing file's
exact spec and required exports as the last focus note after the pinned
request, verify each written module before moving on, and park a model only
after a whole chunk with no progress. Commits `bb52c78`..`a33e335` on `main`
contain these fixes. All five earlier prompt files stay byte-identical.

What happened live on the real default keyless route (no keys, no stubs):

- **Attempt 07**: four chunks (600 s) on the uncensored free pool. Preflight
  fetched and cached all six RFCs and wrote `research.md` plus
  `.termux-code/research-facts.md`; `fetch_url(host/path)` evidence appeared
  for every RFC. No code file landed before the chunk cap, so the attempt was
  archived as an honest error.
- **Attempt 08** (continuation on the same workspace, `--resume`, real
  `Qwen/Qwen4-35B-A3B` and other free uncensored routes): the runner kept
  resuming from the checkpoint. The real model wrote and the per-file probes
  repaired modules through the exact spec lines. By 00:10 UTC the workspace
  contained **7 of 10 valid deliverables**: `research.md` (6 RFC sections,
  exact URLs/dates/facts), `package.json` (exact name/version/private/type/test
  script), and `src/base64url.mjs`, `src/pkce.mjs`, `src/datetime.mjs`,
  `src/json.mjs`, `src/cache.mjs` — each passing `node --check`, the required
  export probe, and the behaviour smoke probe (base64url RFC 4648 vectors and
  strict rejects; PKCE RFC 7636 Appendix B vector and method errors; RFC 3339
  true/false examples; JSON duplicate-key detection; Cache-Control parsing).
- **Still missing at that point**: `src/http.mjs` exists but fails one
  per-file smoke probe (`hasSingleValidHostHeader(['Host: example.com',
  'X-A: b'])` returns false because the Host value is not trimmed);
  `src/cli.mjs` and `test/standards.test.mjs` were not written yet. The finish
  gate and the independent verifier still refuse a pass, so the live score is
  **0 of 6 passing attempts** (the two continuation attempts are recorded as
  errors, not passes).

Bugs found and fixed in the harness during these attempts, each with a commit
on `main` (no refusal, censorship, provider-safety or model-safety changes; no
fake or stub model used):

- `d867007`..`f3f9071` — recover the full staged prompt on resume, keep the
  model when a chunk writes files, exclude `.termux-code` from progress, hold
  research refetch/rewrites, per-file `node --check` + export + behaviour
  probes, and the ten-file order/finish gate.
- `c9b8c2d`, `054318a`, `62aaf87` — compact no-comment writes under the Horde
  output limit; allow `append_file` and `edit_file` to finish a truncated file
  instead of holding them.
- `ea9b9b4`, `cb1ed6c`, `c0dc834` — inject the next file's spec and exact
  required exports, and place that focus note after the pinned request so the
  small model actually follows it.
- `23e58fd`, `d045c44` — fix two false failures in the PKCE smoke probe
  (`createChallenge` validates the verifier before the method; the unsupported
  method probe had passed `S256`).
- `3bb9e02` — `contradictionsIn` compared `Published` across all six RFC
  sections as one label and wrongly flagged the correct different RFC dates;
  it now compares labels only inside the same heading section.
- `a33e335` — strip the absolute workspace path from check errors so the model
  uses the relative `src/...` path instead of writing `tmp/...` inside the
  workspace.

## Tests after these fixes

- Full suite with `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`:
  **3,090 tests, 3,090 pass, 0 fail, exit 0** (duration 408 s, 2026-12-21
  00:14 UTC). `benchmarks/pentest-report.md` was restored after the suite
  rewrote its run metadata.

## What still blocks a live pass

The same two blockers remain, now with exact live evidence:

1. **Free Horde queue congestion and flaky workers.** On 2026-12-20 evening UTC
   the default Horde feed showed 7,000–12,000 queued text jobs for the two
   `Qwen/Qwen4-35B-A3B` workers (ETA reported 2–4 minutes, real waits 10–15+
   minutes), while several uncensored free routes returned empty generations,
   stalled, or parked after a no-progress chunk. Multiple 900–1800 s chunks
   ended with no new reply. A stable/paid provider key or a working uncensored
   route with real capacity is needed to finish the last three files reliably.
2. **Weak keyless model quality.** The free models that answered still need the
   per-file spec/probe notes to avoid wrong exports, unescaped regexes, missing
   trims, or truncated writes. The harness now catches these before moving on,
   but each repair costs another queued model call.

